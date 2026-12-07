import { useEffect, useState } from 'react'
import { Button, Card, Typography } from 'antd'

/** Local preview only. The existing private attachment flow persists the original. */
export default function HiringSourcePreview({ file }: { file: File }) {
  const [url, setUrl] = useState('')
  const [text, setText] = useState('')
  useEffect(() => {
    const next = URL.createObjectURL(file)
    let active = true
    setUrl(next)
    setText('')
    if (/\.txt$/i.test(file.name)) void file.text().then(value => { if (active) setText(value) }).catch(() => {})
    return () => { active = false; URL.revokeObjectURL(next) }
  }, [file])
  return <Card size="small" title={file.name} style={{ width: '100%' }} extra={<Button href={url} download={file.name} disabled={!url}>Download original</Button>}>
    {/\.pdf$/i.test(file.name) && url ? <iframe title={`JD preview: ${file.name}`} src={url} style={{ width: '100%', height: 'min(50vh, 480px)', border: 0 }} />
      : /\.txt$/i.test(file.name) ? <pre style={{ whiteSpace: 'pre-wrap', maxHeight: 360, overflow: 'auto' }}>{text}</pre>
        : <Typography.Text type="secondary">Download the original DOCX to view its full formatting. No parsing is needed to attach it.</Typography.Text>}
    <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>Pending attachment until the request is saved.</Typography.Paragraph>
  </Card>
}
