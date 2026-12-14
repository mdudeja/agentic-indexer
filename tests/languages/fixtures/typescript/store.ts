import type { Task, Project as P } from '@c/types'
import { db } from './db'
import fs = require('fs')
export type { Area } from './areas'
export * as schemas from './schemas'

/** Statuses a task can be in. */
export enum Status {
  Open = 'open',
  Done,
}

export const enum Flag {
  A,
}

/** Reads and writes tasks. */
export interface Repository<T> extends Reader<T> {
  /** Finds one item. */
  find(id: string): Promise<T | null>
  readonly size: number
}

export type TaskInput = {
  title: string
  run(): void
}

type Handler = (task: Task) => void

export abstract class BaseStore<T> implements Repository<T> {
  protected items: T[] = []
  abstract find(id: string): Promise<T | null>
  get size(): number {
    return this.items.length
  }
}

export class TaskStore extends BaseStore<Task> {
  private readonly key = process.env.STORE_KEY

  async find(id: string): Promise<Task | null> {
    const rows = await db.select(id)
    const first: Task | undefined = rows[0]
    return first ?? null
  }
}

export namespace Internal {
  export function reset(store: TaskStore): void {
    store.find('x')
  }
}

declare function external(name: string): number

export function createStore(projects: P[], onChange?: Handler): TaskStore {
  for (const project of projects) {
    void project
  }
  return new TaskStore()
}
export type * from './types'
export type * as models from './models'
