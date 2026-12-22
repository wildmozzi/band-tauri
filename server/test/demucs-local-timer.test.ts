/**
 * #307 6번 (PR #312에서 발견): local provider의 30분 setTimeout이 프로세스가 끝난 뒤에도 남아 이벤트 루프를 붙잡았다.
 * 끝나면 지워지는지, 별도 Node 프로세스로 local 분리를 한 번 돌리고 그 프로세스가 곧바로 끝나는지로 본다.
 * Python 없이 결정적으로: PYTHON_PATH를 node로 두면 demucs_separate.py를 JS로 읽다 문법 오류로 exit 1 → 실패 결과.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const provider = path.join(__dirname, '..', 'src', 'services', 'demucsProvider.ts').replace(/\\/g, '/')

describe('demucsProvider local: 30-minute timeout is cleared when the process ends', () => {
  it('the host process exits right after a failed local run (no lingering timer)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'band-demucs-timer-'))
    const input = path.join(dir, 'song.mp3')
    fs.writeFileSync(input, Buffer.from([0x49, 0x44, 0x33, 0x03]))
    const script = `
      const { separateAudioWithProvider } = await import(${JSON.stringify('file:///' + provider.replace(/^\//, ''))})
      const r = await separateAudioWithProvider(${JSON.stringify(input)})
      process.stdout.write('RESULT ' + JSON.stringify({ success: r.success, timeout: /Timeout/.test(r.error ?? ''), code: /failed with code 1/.test(r.error ?? '') }) + '\\n')
    `
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
      env: { ...process.env, DEMUCS_PROVIDER: 'local', PYTHON_PATH: process.execPath },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', d => { out += d })
    const started = Date.now()
    const exitCode = await new Promise<number | null>((resolve) => {
      const guard = setTimeout(() => { child.kill(); resolve(-1) }, 30_000)
      child.on('close', code => { clearTimeout(guard); resolve(code) })
    })
    fs.rmSync(dir, { recursive: true, force: true })
    assert.notEqual(exitCode, -1, `host process still alive after 30s (timer not cleared). stdout: ${out}`)
    assert.equal(exitCode, 0)
    const line = out.split('\n').find(l => l.startsWith('RESULT '))
    assert.ok(line, out)
    // 결과는 예전과 같다: 스크립트가 0이 아닌 코드로 끝나면 `demucs failed with code N` 실패
    assert.deepEqual(JSON.parse(line.slice(7)), { success: false, timeout: false, code: true })
    assert.ok(Date.now() - started < 30_000)
  })
})
