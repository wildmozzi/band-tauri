import { FormGroup, Switch } from '../../../shared/ui/kit'

/** 공개 여부: 켜면 합주실 목록에 보인다 */
export function VisibilityField({ isPrivate, onChange }: { isPrivate: boolean; onChange: (isPrivate: boolean) => void }) {
  return (
    <FormGroup label="공개 여부">
      <Switch
        touch
        checked={!isPrivate}
        onChange={(shown) => onChange(!shown)}
        description={isPrivate ? '목록에 보이지 않습니다. 초대 링크나 방 코드로만 들어올 수 있습니다' : '합주실 목록에 표시됩니다'}
      >
        합주실 목록에 공개
      </Switch>
    </FormGroup>
  )
}
