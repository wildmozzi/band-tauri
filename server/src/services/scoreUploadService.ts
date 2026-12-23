import * as path from 'path'
import { safeUnlink } from '../lib/files'
import { matchesFileSignature, type Uploads } from '../lib/uploads'
import { convertMp3ToMidi } from './amtService'
import { convertPdfToMusicXml, type OmrConfig } from './omrService'

/**
 * 악보 업로드 1건 처리 (#307 6번: routes/music.ts에서 옮김) — 형식 검사 → 형식별 분기 → 소유자 기록 → 정리.
 * 라우트는 이 결과(status·body)를 그대로 응답한다. 응답 문구·상태 코드는 옮기기 전과 같다.
 *
 * 올린 원본의 정리는 finally 한 곳이다: 남기는 경우(XML·MIDI 원본, MP3 원본 — 소유자를 기록해 내려받을 수 있다)만
 * keep을 켜고, 나머지(서명 불일치·변환 실패·PDF 변환 성공 뒤 원본·예외)는 모두 지운다.
 * 500 응답에는 고정 문구만 넣고 변환기의 원문 오류는 console.error로만 남긴다.
 */
export interface ScoreUploadResult {
  status: number
  body: Record<string, unknown>
}

export interface ScoreUploadDeps {
  uploads: Uploads
  omr: OmrConfig
}

const SCORE_EXTENSIONS = ['.xml', '.musicxml', '.mid', '.midi']

export async function processScoreUpload(file: Express.Multer.File, userId: string, deps: ScoreUploadDeps): Promise<ScoreUploadResult> {
  const { uploads } = deps
  const ext = path.extname(file.originalname).toLowerCase()
  let keep = false

  try {
    console.log(`[Music Upload] 파일 수신: ${file.originalname} (${ext})`)

    // 확장자만 믿지 않고 매직 바이트 확인
    if (!matchesFileSignature(file.path, ext)) {
      return { status: 400, body: { success: false, error: '파일 내용이 확장자와 일치하지 않습니다.' } }
    }

    // XML 또는 MIDI 파일: 바로 성공 응답 (원본을 남긴다)
    if (SCORE_EXTENSIONS.includes(ext)) {
      uploads.recordOwner(file.filename, userId)
      keep = true
      return {
        status: 200,
        body: {
          success: true,
          fileType: ext.includes('xml') ? 'xml' : 'midi',
          fileName: file.filename,
          originalName: file.originalname,
          filePath: `/uploads/${file.filename}`,
          message: '파일 업로드 성공',
        },
      }
    }

    // PDF: OMR로 MusicXML 변환 (성공해도 원본 PDF는 지운다)
    if (ext === '.pdf') {
      console.log('[Music Upload] PDF 파일 변환 시작 (OMR)')
      const omrResult = await convertPdfToMusicXml(file.path, deps.omr)
      if (!omrResult.success || !omrResult.musicXmlPath) {
        console.error('[Music Upload] PDF 변환 실패:', omrResult.error)
        return { status: 500, body: { success: false, error: 'PDF 악보를 변환하지 못했습니다.' } }
      }
      const xmlFileName = path.basename(omrResult.musicXmlPath)
      uploads.recordOwner(xmlFileName, userId)
      return {
        status: 200,
        body: {
          success: true,
          fileType: 'pdf', // 원본이 PDF였음을 표시
          fileName: xmlFileName,
          originalName: file.originalname,
          filePath: `/uploads/${xmlFileName}`,
          message: 'PDF 악보를 MusicXML로 변환했습니다',
          converted: true,
          warnings: omrResult.warnings,
        },
      }
    }

    // MP3: AMT로 MIDI 변환 (원본 MP3도 소유자를 기록해 남긴다)
    if (ext === '.mp3') {
      console.log('[Music Upload] MP3 파일 변환 시작')
      const conversionResult = await convertMp3ToMidi(file.path)
      if (!conversionResult.success || !conversionResult.midiPath) {
        console.error('[Music Upload] MP3 변환 실패:', conversionResult.error)
        return { status: 500, body: { success: false, error: 'MP3 파일을 변환하지 못했습니다.' } }
      }
      const midiFileName = path.basename(conversionResult.midiPath)
      uploads.recordOwner(midiFileName, userId)
      uploads.recordOwner(file.filename, userId)
      keep = true
      return {
        status: 200,
        body: {
          success: true,
          fileType: 'midi',
          fileName: midiFileName,
          originalName: file.originalname,
          filePath: `/uploads/${midiFileName}`,
          message: 'MP3 파일을 MIDI로 변환했습니다',
          converted: true,
        },
      }
    }

    // 이 코드에 도달하면 안 됨 (multer fileFilter에서 걸러짐)
    return { status: 400, body: { success: false, error: '지원하지 않는 파일 형식입니다.' } }
  } finally {
    if (!keep) safeUnlink(file.path)
  }
}
