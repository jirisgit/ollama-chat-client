import { useEffect, useState } from 'react'
import { Check, Copy, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { copyText } from '@/lib/utils'

export function CopyButton({ getText, label: idle, className }: { getText: () => string; label: string; className?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (state === 'idle') return
    const id = setTimeout(() => setState('idle'), 1500)
    return () => clearTimeout(id)
  }, [state])

  const label = state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : idle
  return (
    <Button
      type="button"
      variant="outline"
      size="icon-xs"
      aria-label={label}
      title={label}
      className={className}
      onClick={() => copyText(getText()).then(() => setState('copied'), () => setState('failed'))}
    >
      {state === 'copied' ? <Check /> : state === 'failed' ? <X /> : <Copy />}
    </Button>
  )
}
