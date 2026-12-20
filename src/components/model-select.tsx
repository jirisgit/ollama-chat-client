import { Eye } from 'lucide-react'
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue,
} from '@/components/ui/select'
import type { Model } from '@/lib/ollama'

type Props = {
  models: Model[]
  loading: boolean
  value: string
  onChange: (model: string) => void
  onOpen: () => void
}

export function ModelSelect({ models, loading, value, onChange, onOpen }: Props) {
  return (
    <Select value={value} onValueChange={onChange} onOpenChange={(open) => open && onOpen()}>
      <SelectTrigger size="sm" aria-label="Model" className="min-w-0">
        <SelectValue placeholder="Select a model">{value}</SelectValue>
      </SelectTrigger>
      <SelectContent position="popper" side="top" align="start" className="max-h-80">
        <SelectGroup>
          {models.length === 0 && (
            <SelectLabel>{loading ? 'Loading models…' : 'No models available'}</SelectLabel>
          )}
          {models.map((m) => (
            <SelectItem key={m.name} value={m.name}>
              {m.name}
              {m.vision && <Eye aria-label="Reads images" className="text-muted-foreground" />}
              <span className="text-xs text-muted-foreground tabular-nums">{(m.size / 1e9).toFixed(1)} GB</span>
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}
