import { useMemo } from 'react'
import { Card, Badge } from '@/components/ui'
import type { Task } from '@c/types'

type Props = {
  tasks: Task[]
  onOpen: (task: Task) => void
}

/** Lists tasks as cards. */
export function TaskList({ tasks, onOpen }: Props) {
  const sorted = useMemo(() => [...tasks].sort(byTitle), [tasks])
  return (
    <div>
      {sorted.map((task) => (
        <Card key={task.id} onClick={() => onOpen(task)}>
          <Badge variant="outline">{task.title}</Badge>
        </Card>
      ))}
    </div>
  )
}

export const byTitle = (a: Task, b: Task) => a.title.localeCompare(b.title)
