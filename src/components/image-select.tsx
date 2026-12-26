import { useState } from 'react'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { imageLabel, IMAGES } from '../../shared/images'

const AUTO = 'auto'
const OTHER = 'other'

/** Picks the Docker image. An empty value means automatic. `guess` is what that gives, once the folder has been read. */
export function ImageSelect({ value, guess, onChange }: { value: string; guess?: string; onChange: (image: string) => void }) {
  const [typing, setTyping] = useState(false)
  const other = typing || (!!value && !IMAGES.some((i) => i.name === value))
  return (
    <div className="space-y-1.5">
      <Select
        value={other ? OTHER : value || AUTO}
        onValueChange={(next) => {
          setTyping(next === OTHER)
          onChange(next === AUTO || next === OTHER ? '' : next)
        }}
      >
        <SelectTrigger id="task-image" className="w-full min-w-0"><SelectValue /></SelectTrigger>
        <SelectContent position="popper" align="start">
          <SelectGroup>
            <SelectItem value={AUTO}>Automatic{guess && `: ${imageLabel(guess)}`}</SelectItem>
            {IMAGES.map((i) => <SelectItem key={i.name} value={i.name}>{i.label}</SelectItem>)}
            <SelectItem value={OTHER}>Other…</SelectItem>
          </SelectGroup>
        </SelectContent>
      </Select>
      {other && (
        <>
          <Input aria-label="Name of the Docker image" aria-describedby="task-image-other" value={value} spellCheck={false} autoComplete="off" placeholder="php:8-cli" onChange={(e) => onChange(e.target.value)} />
          <p id="task-image-other" className="text-xs text-muted-foreground">Any image from Docker Hub. System packages and the virtual screen need one based on Debian or Ubuntu, so not Alpine. Empty means automatic.</p>
        </>
      )}
    </div>
  )
}
