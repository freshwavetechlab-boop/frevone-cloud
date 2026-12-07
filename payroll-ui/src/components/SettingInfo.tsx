import { Button, Popover } from 'antd'
import { InfoCircleOutlined } from '@ant-design/icons'
import type { SettingHelpText } from '../utils/recruitmentSettingHelp'
import './SettingInfo.css'

export default function SettingInfo({ help }: { help: SettingHelpText }) {
  return <span className="setting-info-label"><span>{help.label}</span><Popover trigger={['hover', 'focus', 'click']} title={help.label}
    content={<div className="setting-info-content"><p>{help.summary}</p><dl><dt>On</dt><dd>{help.on}</dd><dt>Off</dt><dd>{help.off}</dd></dl>{help.note && <p className="setting-info-note">{help.note}</p>}</div>}>
    <Button type="text" size="small" className="setting-info-button" icon={<InfoCircleOutlined />} aria-label={`Help: ${help.label}`} onClick={event => {
      // Opening help inside a checkbox label must not change the setting.
      event.preventDefault(); event.stopPropagation()
    }} />
  </Popover></span>
}
