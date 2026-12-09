import { CheckCircleOutlined } from '@ant-design/icons'
import { Button, Result, Space, Tag } from 'antd'

export default function PublicApplicationSuccess({ applicationCode, resumeUpdated, canTrack, onTrack }: {
  applicationCode: string
  resumeUpdated: boolean
  canTrack: boolean
  onTrack: () => void
}) {
  return <Result status="success" title={resumeUpdated ? 'Resume updated' : 'Application submitted'}
    subTitle={resumeUpdated ? 'Your updated resume has been received.' : 'Your application has been received. Our recruitment team will review it.'}
    extra={<Space direction="vertical" size={12}>
      <Tag color="green" icon={<CheckCircleOutlined />}>{applicationCode}</Tag>
      {canTrack && <Button onClick={onTrack}>View application status</Button>}
      <p>Save this application reference for future communication.</p>
      {canTrack && <p>Your tracking PIN is the 6-digit code from your first verification email. If you reset it, use your new PIN; otherwise use your original PIN.</p>}
    </Space>} />
}
