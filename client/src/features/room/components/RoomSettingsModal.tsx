import type { FormEvent } from 'react'
import { AVAILABLE_INSTRUMENTS, COMMON_TAGS, GENRES, maxParticipantOptionsFor, MAX_PARTICIPANTS_HINT, MAX_PARTICIPANTS_LABEL, maxParticipantsOptionLabel } from '../../rooms'
import { Checkbox, Dialog, Select, TextArea, TextInput, UiButton } from '../../../shared/ui/kit'
import type { DetailRoom } from '../roomDetailModel'
import type { PasswordMode, RoomSettingsForm } from '../hooks/useRoomSettingsForm'
import styles from './RoomSettingsModal.module.css'

/** 아직 넣지 않은 악기를 고르는 목록의 첫 줄(아무것도 고르지 않은 상태) */
const ADD_NONE = ''

/** 방 설정 대화상자 (방장용): 제목·설명·장르·인원·태그·악기 구성·참여 방식·공개 여부·비밀번호. 입력 상태와 저장은 useRoomSettingsForm */
export function RoomSettingsModal({ room, form }: { room: DetailRoom; form: RoomSettingsForm }) {
  const { editTags, editInstrumentSlots, availableToAdd, editFreeJoin, editIsPrivate, editPasswordMode, settingsSaving } = form
  const passwordModes: { value: PasswordMode; label: string }[] = [
    { value: 'keep', label: '그대로' },
    { value: 'set', label: room.has_password ? '변경' : '설정' },
    ...(room.has_password ? [{ value: 'clear' as const, label: '해제' }] : []),
  ]
  const addCustomTag = (e: FormEvent) => {
    e.preventDefault()
    form.handleAddEditCustomTag()
  }

  return (
    <Dialog
      title="합주실 설정"
      onClose={form.closeRoomSettings}
      size="lg"
      className={styles.body}
      footer={
        <>
          <UiButton touch onClick={form.closeRoomSettings} disabled={settingsSaving}>
            취소
          </UiButton>
          <UiButton touch variant="primary" onClick={form.handleSaveRoomSettings} disabled={settingsSaving}>
            {settingsSaving ? '저장 중…' : '저장'}
          </UiButton>
        </>
      }
    >
      <div className={styles.group}>
        <label className={styles.label} htmlFor="room-settings-title">
          방 제목 (필수)
        </label>
        <TextInput
          touch
          id="room-settings-title"
          value={form.editTitle}
          onChange={(e) => form.setEditTitle(e.target.value)}
          placeholder="예: 주말 재즈 세션"
          maxLength={100}
          required
        />
      </div>

      <div className={styles.group}>
        <label className={styles.label} htmlFor="room-settings-description">
          설명
        </label>
        <TextArea
          touch
          id="room-settings-description"
          value={form.editDescription}
          onChange={(e) => form.setEditDescription(e.target.value)}
          rows={3}
          maxLength={500}
          placeholder="어떤 합주를 하고 싶으신가요? (선택사항)"
        />
      </div>

      <div className={styles.row}>
        <div className={styles.group}>
          <span className={styles.label}>장르</span>
          <Select touch label="장르" value={form.editGenre} onChange={form.setEditGenre} options={GENRES.map((g) => ({ value: g, label: g }))} />
        </div>
        <div className={styles.group}>
          <span className={styles.label}>{MAX_PARTICIPANTS_LABEL}</span>
          <Select
            touch
            label={MAX_PARTICIPANTS_LABEL}
            aria-describedby="room-settings-max-hint"
            value={String(form.editMaxParticipants)}
            onChange={(v) => form.setEditMaxParticipants(Number(v))}
            options={maxParticipantOptionsFor(form.editMaxParticipants).map((n) => ({ value: String(n), label: maxParticipantsOptionLabel(n) }))}
          />
        </div>
      </div>
      <p id="room-settings-max-hint" className={styles.hint}>
        {MAX_PARTICIPANTS_HINT}
      </p>

      <div className={styles.group} role="group" aria-label="태그">
        <span className={styles.label}>태그</span>
        <div className={styles.chips}>
          {COMMON_TAGS.map((tag) => (
            <UiButton touch key={tag} size="sm" pressed={editTags.includes(tag)} onClick={() => form.handleEditTagToggle(tag)}>
              {tag}
            </UiButton>
          ))}
        </div>
        <form className={styles.inline} onSubmit={addCustomTag}>
          <TextInput
            touch
            aria-label="직접 쓴 태그"
            placeholder="태그 직접 쓰기"
            value={form.editCustomTag}
            onChange={(e) => form.setEditCustomTag(e.target.value)}
            maxLength={20}
          />
          <UiButton touch type="submit">
            추가
          </UiButton>
        </form>
        {editTags.length > 0 && (
          <ul className={styles.chips} aria-label="고른 태그">
            {editTags.map((tag) => (
              <li key={tag} className={styles.picked}>
                {tag}
                <UiButton touch size="xs" variant="ghost" aria-label={`${tag} 태그 빼기`} onClick={() => form.handleEditTagToggle(tag)}>
                  빼기
                </UiButton>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className={styles.group} role="group" aria-label="악기 구성">
        <span className={styles.label}>악기 구성</span>
        <p className={styles.hint}>악기마다 연주할 수 있는 인원을 정하세요 (모두 {form.editTotalSlots}자리)</p>
        <ul className={styles.slots}>
          {editInstrumentSlots.map((slot) => {
            const name = AVAILABLE_INSTRUMENTS.find((i) => i.id === slot.instrument)?.name || slot.instrument
            return (
              <li key={slot.instrument} className={styles.slot}>
                <span className={styles.slotName}>{name}</span>
                <UiButton touch size="sm" aria-label={`${name} 자리 줄이기`} disabled={slot.count <= 0} onClick={() => form.handleSlotCountChange(slot.instrument, slot.count - 1)}>
                  −
                </UiButton>
                <span className={styles.slotCount} aria-label={`${name} ${slot.count}자리`}>
                  {slot.count}
                </span>
                <UiButton touch size="sm" aria-label={`${name} 자리 늘리기`} disabled={slot.count >= 10} onClick={() => form.handleSlotCountChange(slot.instrument, slot.count + 1)}>
                  +
                </UiButton>
                <UiButton touch size="sm" variant="ghost" aria-label={`${name} 빼기`} onClick={() => form.handleRemoveInstrument(slot.instrument)}>
                  빼기
                </UiButton>
              </li>
            )
          })}
        </ul>
        {availableToAdd.length > 0 && (
          <Select
            touch
            label="악기 추가"
            value={ADD_NONE}
            onChange={(id) => {
              if (id !== ADD_NONE) form.handleAddInstrument(id)
            }}
            options={[{ value: ADD_NONE, label: '+ 악기 추가' }, ...availableToAdd.map((inst) => ({ value: inst.id, label: inst.name }))]}
          />
        )}
      </div>

      <div className={styles.group}>
        <span className={styles.label}>참여 방식</span>
        <Checkbox touch checked={editFreeJoin} onChange={form.setEditFreeJoin}>
          자유 참여
        </Checkbox>
        <p className={styles.hint}>{editFreeJoin ? '누구나 바로 연주자로 참여할 수 있습니다' : '방장이 승인해야 연주자로 참여할 수 있습니다'}</p>
      </div>

      {/* 공개 여부·비밀번호는 서버가 그 값을 내려 줄 때만(마이그레이션 008 이후) */}
      {room.is_private !== undefined && (
        <div className={styles.group}>
          <span className={styles.label}>공개 여부</span>
          <Checkbox touch checked={!editIsPrivate} onChange={(shown) => form.setEditIsPrivate(!shown)}>
            합주실 목록에 공개
          </Checkbox>
          <p className={styles.hint}>
            {editIsPrivate ? '목록에 보이지 않습니다. 초대 링크나 방 코드로만 들어올 수 있습니다' : '합주실 목록에 표시됩니다'}
          </p>
        </div>
      )}

      {room.has_password !== undefined && (
        <div className={styles.group}>
          <span className={styles.label}>비밀번호 {room.has_password ? '(설정됨)' : '(없음)'}</span>
          <div className={styles.inline}>
            <Select touch label="비밀번호 바꾸기" value={editPasswordMode} onChange={form.setEditPasswordMode} options={passwordModes} />
            {editPasswordMode === 'set' && (
              <TextInput
                touch
                type="password"
                aria-label="새 비밀번호"
                autoComplete="new-password"
                placeholder="6~64자"
                value={form.editPassword}
                onChange={(e) => form.setEditPassword(e.target.value)}
                maxLength={64}
              />
            )}
          </div>
          <p className={styles.hint}>이미 들어와 있는 참여자는 그대로 남습니다. 새로 들어오는 사람부터 적용됩니다.</p>
        </div>
      )}
    </Dialog>
  )
}
