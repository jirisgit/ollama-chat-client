import { useCallback, useEffect, useState } from 'react'
import { Boxes, Download, FolderCode, LoaderCircle, MessageSquare, Moon, Settings, Sun } from 'lucide-react'
import { ChatTabs } from '@/components/chat-tabs'
import { ChatView } from '@/components/chat-view'
import { ModelsDialog } from '@/components/models-dialog'
import { ProjectsView } from '@/components/projects-view'
import { SetupDialog } from '@/components/setup-dialog'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent } from '@/components/ui/tabs'
import { useChats } from '@/lib/chats'
import { useDownloads } from '@/lib/downloads'
import { downloadChat } from '@/lib/export'
import { listModels, type Model } from '@/lib/ollama'
import { getSetup } from '@/lib/setup'
import { useTasks } from '@/lib/tasks'
import { cn } from '@/lib/utils'

function toggleTheme() {
  const dark = document.documentElement.classList.toggle('dark')
  localStorage.setItem('theme', dark ? 'dark' : 'light')
}

const SETUP_SEEN = 'ollama-setup-seen'
const VIEW = 'ollama-view'

export default function App() {
  const { chats, activeId, canReopen, ...actions } = useChats()
  const [models, setModels] = useState<Model[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  /** Undefined until known. Only the computer that runs the app can change its setup. */
  const [canSetUp, setCanSetUp] = useState<boolean>()
  const [modelsOpened, setModelsOpened] = useState(false)
  const [setupOpened, setSetupOpened] = useState(false)
  const [setupStep, setSetupStep] = useState(0)
  const [view, setView] = useState(() => (localStorage.getItem(VIEW) === 'projects' ? 'projects' : 'chats'))
  const [setupSeen, setSetupSeen] = useState(() => !!localStorage.getItem(SETUP_SEEN))
  // Opens by itself if there is nothing to chat with, until it was closed once.
  if (canSetUp && !setupSeen && !setupOpened && !loading && models.length === 0) setSetupOpened(true)

  const refreshModels = useCallback(() => {
    listModels()
      .then(
        (list) => {
          setModels(list)
          setError('')
        },
        (e: Error) => setError(e.message),
      )
      .finally(() => setLoading(false))
  }, [])
  useEffect(refreshModels, [refreshModels])
  const downloads = useDownloads(!!canSetUp, refreshModels)
  const tasks = useTasks(!!canSetUp)
  // Projects need the same access to this computer as the setup.
  const projects = view === 'projects' && !!canSetUp
  const show = (next: 'chats' | 'projects') => {
    localStorage.setItem(VIEW, next)
    setView(next)
  }
  const openSetup = (step = 0) => {
    setSetupStep(step)
    setSetupOpened(true)
  }
  useEffect(() => {
    getSetup().then(() => setCanSetUp(true), () => setCanSetUp(false))
  }, [])

  const closeSetup = () => {
    localStorage.setItem(SETUP_SEEN, '1')
    setSetupSeen(true)
    setSetupOpened(false)
    refreshModels()
  }

  const chat = chats.find((c) => c.id === activeId)!

  return (
    <Tabs value={activeId} onValueChange={actions.select} className="h-dvh gap-0">
      <header className="flex items-center gap-2 border-b px-3 py-2">
        {canSetUp && (
          <nav aria-label="View" className={cn('flex shrink-0 gap-1', !projects && 'border-r pr-2')}>
            <Button variant={projects ? 'ghost' : 'secondary'} aria-label="Chats" aria-current={!projects || undefined} title="Chats" onClick={() => show('chats')}>
              <MessageSquare /> <span className="hidden lg:inline">Chats</span>
            </Button>
            <Button variant={projects ? 'secondary' : 'ghost'} aria-label="Projects" aria-current={projects || undefined} title={tasks.running ? 'Projects (a task is running)' : 'Projects: let a model work on a folder'} onClick={() => show('projects')}>
              {tasks.running ? <LoaderCircle className="animate-spin" /> : <FolderCode />}
              <span className="hidden lg:inline">Projects</span>
              {tasks.news && !projects && <span role="img" aria-label="A task is done" className="size-2 shrink-0 rounded-full bg-primary" />}
            </Button>
          </nav>
        )}
        {projects ? <div className="flex-1" /> : (
          <>
            <ChatTabs
              chats={chats}
              canReopen={canReopen}
              onAdd={actions.add}
              onClose={actions.close}
              onReopen={actions.reopen}
            />
            <Button
              variant="ghost"
              size="icon"
              aria-label="Export chat as Markdown"
              title="Export chat as Markdown"
              disabled={chat.messages.length === 0}
              onClick={() => downloadChat(chat)}
            >
              <Download />
            </Button>
          </>
        )}
        {canSetUp && (
          <Button
            variant="ghost"
            size="icon"
            aria-label="Models"
            title={downloads.running ? 'Models (downloading)' : 'Models: search and download'}
            onClick={() => setModelsOpened(true)}
          >
            {downloads.running ? <LoaderCircle className="animate-spin" /> : <Boxes />}
          </Button>
        )}
        {canSetUp && (
          <Button variant="ghost" size="icon" aria-label="Setup" title="Setup" onClick={() => openSetup()}>
            <Settings />
          </Button>
        )}
        <Button variant="ghost" size="icon" aria-label="Toggle dark mode" title="Toggle dark mode" onClick={toggleTheme}>
          <Sun className="dark:hidden" />
          <Moon className="hidden dark:block" />
        </Button>
      </header>

      {error && (
        <div role="alert" className="flex items-center justify-center gap-3 border-b px-4 py-2 text-sm text-destructive">
          {error}
          <Button variant="outline" size="sm" onClick={refreshModels}>Try again</Button>
          {canSetUp && <Button variant="outline" size="sm" onClick={() => openSetup()}>Open setup</Button>}
        </div>
      )}

      {projects ? (
        <ProjectsView
          tasks={tasks}
          models={models}
          loadingModels={loading}
          onRefreshModels={refreshModels}
          onGetModel={() => setModelsOpened(true)}
          onSetup={() => openSetup(2)}
        />
      ) : <TabsContent key={chat.id} value={chat.id} tabIndex={-1} className="min-h-0">
        <ChatView
          chat={chat}
          models={models}
          loadingModels={loading}
          onOpenModels={refreshModels}
          onModel={(model) => actions.setModel(chat.id, model)}
          onDraft={(draft) => actions.setDraft(chat.id, draft)}
          onAttach={(files) => actions.attach(chat.id, files)}
          onDetach={(id) => actions.detach(chat.id, id)}
          onSend={() => actions.send(chat)}
          onRetry={() => actions.retry(chat)}
          onStop={() => actions.stop(chat.id)}
        />
      </TabsContent>}
      {modelsOpened && <ModelsDialog models={models} downloads={downloads} onClose={() => setModelsOpened(false)} />}
      {setupOpened && <SetupDialog startAt={setupStep} models={models} downloads={downloads} onClose={closeSetup} onConnected={refreshModels} />}
    </Tabs>
  )
}
