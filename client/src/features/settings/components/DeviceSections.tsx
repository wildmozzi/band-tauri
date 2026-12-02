import type { DeviceInfo, DriverKind } from '../../../native/engineApi'
import { deviceNameFromId } from '../../../native/deviceFallback'
import { DRIVER_OPTIONS } from '../../../native/engineConfig'
import { FormField, Icon, Select, UiButton, type SelectOption } from '../../../shared/ui/kit'
import type { AudioSettingsContextType } from '../AudioSettingsContext'
import { driverChoices, exclusiveModeHint } from '../driverSupport'
import { Hint } from './Hint'
import { SettingsNotice } from './SettingsNotice'
import { SettingsSection } from './SettingsSection'

type Props = Pick<
  AudioSettingsContextType,
  'config' | 'updateConfig' | 'inputDevices' | 'outputDevices' | 'missingDevices' | 'supportedDrivers' | 'refreshDevices'
>

/** 고르지 않은 값("기본 장치") */
const DEFAULT_DEVICE = ''

/** 장치 선택지: 기본 장치, (저장된 장치가 이 PC에 없으면 그 이름), 찾은 장치들 */
function deviceOptions(devices: DeviceInfo[], missing: string | null, name: (d: DeviceInfo) => string): SelectOption<string>[] {
  return [
    { value: DEFAULT_DEVICE, label: '기본 장치' },
    ...(missing ? [{ value: missing, label: `(이 PC에 없음) ${deviceNameFromId(missing)} — 기본 장치 사용` }] : []),
    ...devices.map((d) => ({ value: d.id, label: `${name(d)}${d.isDefault ? ' · 기본' : ''}` })),
  ]
}

/** WASAPI 공유·독점 안내(P1-19). 공유일 때는 눈에 띄게 하고 한 번에 바꾸는 버튼을 둔다 */
function ExclusiveHint({ config, supportedDrivers, updateConfig }: Pick<AudioSettingsContextType, 'config' | 'supportedDrivers' | 'updateConfig'>) {
  const hint = exclusiveModeHint(config, supportedDrivers)
  if (!hint) return null
  if (!hint.emphasized) return <Hint data-testid="exclusive-hint">{hint.text}</Hint>
  return (
    <div role="note" data-testid="exclusive-hint">
      <SettingsNotice
        tone="warn"
        actions={
          hint.canSwitch ? (
            <UiButton size="sm" onClick={() => updateConfig({ inputDriver: 'wasapiExclusive', outputDriver: 'wasapiExclusive' })}>
              WASAPI 독점으로 바꾸기
            </UiButton>
          ) : undefined
        }
      >
        {hint.text}
      </SettingsNotice>
    </div>
  )
}

/**
 * 입력·출력 절: 드라이버와 장치. 이 값들은 PC마다 달라 이 PC에만 저장한다(P2-27 후속).
 * 이 배포본에 없는 드라이버(예: ASIO 없이 빌드)는 고를 수 없게 하고 이유를 보인다(P2-7). 저장된 장치가 이 PC에 없으면
 * 선택지에 그대로 남긴다 — 저장값은 사용자가 바꿀 때만 바뀐다(P2-27).
 */
export function DeviceSections({ config, updateConfig, inputDevices, outputDevices, missingDevices, supportedDrivers, refreshDevices }: Props) {
  const drivers = driverChoices(supportedDrivers)
  const driverOptions: SelectOption<DriverKind>[] = drivers.map((d) => ({
    value: d.id,
    label: d.disabled ? `${d.label} (이 배포본에 없음)` : d.label,
    disabled: d.disabled,
  }))
  const unsupportedReasons = drivers.flatMap((d) => (d.reason ? [d.reason] : []))

  return (
    <>
      <SettingsSection title="입력">
        <ExclusiveHint config={config} supportedDrivers={supportedDrivers} updateConfig={updateConfig} />
        <Hint data-testid="device-local-note">
          드라이버·장치·입력 채널·장치 버퍼는 PC마다 달라 계정으로 다른 PC에 따라가지 않고 이 PC에만 저장됩니다(코덱·프레임·모노/스테레오·지터 버퍼는 계정에 저장).
          그래서 프리셋 표시는 PC마다 다를 수 있습니다.
        </Hint>
        <FormField layout="row" id="input-driver" label="드라이버" hint={DRIVER_OPTIONS.find((d) => d.id === config.inputDriver)?.desc}>
          {(control) => (
            <Select {...control} label="입력 드라이버" value={config.inputDriver} options={driverOptions} onChange={(inputDriver) => updateConfig({ inputDriver })} />
          )}
        </FormField>
        {unsupportedReasons.map((reason) => (
          <Hint key={reason} data-testid="driver-unsupported">
            {reason}
          </Hint>
        ))}
        <FormField
          layout="row"
          id="input-device"
          label="장치"
          hint={inputDevices.length === 0 ? '이 드라이버로 찾은 입력 장치가 없습니다.' : undefined}
        >
          {(control) => (
            <Select
              {...control}
              label="입력 장치"
              value={config.inputDevice ?? DEFAULT_DEVICE}
              options={deviceOptions(inputDevices, missingDevices.input, (d) => `${d.name} (${d.channels}ch)`)}
              onChange={(id) => updateConfig({ inputDevice: id || null })}
            />
          )}
        </FormField>
      </SettingsSection>

      <SettingsSection title="출력">
        <FormField layout="row" id="output-driver" label="드라이버">
          {(control) => (
            <Select {...control} label="출력 드라이버" value={config.outputDriver} options={driverOptions} onChange={(outputDriver) => updateConfig({ outputDriver })} />
          )}
        </FormField>
        <FormField
          layout="row"
          id="output-device"
          label="장치"
          hint={config.inputDriver === 'asio' && config.outputDriver === 'asio' ? 'ASIO는 입력과 출력을 같은 장치(드라이버)로 엽니다.' : undefined}
        >
          {(control) => (
            <Select
              {...control}
              label="출력 장치"
              value={config.outputDevice ?? DEFAULT_DEVICE}
              options={deviceOptions(outputDevices, missingDevices.output, (d) => d.name)}
              onChange={(id) => updateConfig({ outputDevice: id || null })}
            />
          )}
        </FormField>
        <div>
          <UiButton size="sm" icon={<Icon name="refresh" />} onClick={() => void refreshDevices()}>
            장치 새로고침
          </UiButton>
        </div>
      </SettingsSection>
    </>
  )
}
