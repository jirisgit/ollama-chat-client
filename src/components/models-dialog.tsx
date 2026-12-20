import { ModelBrowser } from '@/components/model-browser'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import type { Downloads } from '@/lib/downloads'
import type { Model } from '@/lib/ollama'

export function ModelsDialog({ models, downloads, onClose }: { models: Model[]; downloads: Downloads; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <div className="space-y-1 pr-8">
          <DialogTitle>Models</DialogTitle>
          <DialogDescription>Models are stored on the computer that runs Ollama.</DialogDescription>
        </div>
        <DialogBody>
          <ModelBrowser models={models} downloads={downloads} />
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}
