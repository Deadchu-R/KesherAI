/**  
 * MainThreadDispatcher: typed contract for safe tool execution on Unity's main thread.  
 *  
 * Backed by EditorApplication.update on the C# side (KesherLink.cs), this dispatcher ensures that  
 * editor-only APIs are never invoked from background threads or async callbacks. The Node side queues  
 * work through {@link UnityLink.send}, which KesherLink drains inside its Tick() callback registered  
 * with EditorApplication.update.  
 */  
  
import type { UnityLink } from "./unity-link.js";  
  
/** A task that must run on Unity's main thread. */
export interface MainThreadTask<_T = unknown> {
  /** The command name KesherLink.cs dispatches inside EditorApplication.update. */
  readonly cmd: string;
  /** Flat arguments serialized into the protocol line. */
  readonly args?: Record<string, unknown>;
  /** Per-task timeout in milliseconds; defaults to the link-level timeout when omitted. */
  readonly timeoutMs?: number;
}
  
/** Options for {@link MainThreadDispatcher.dispatch}. */  
export interface DispatchOptions {  
  /** Timeout applied when a task does not specify its own. */  
  readonly defaultTimeoutMs?: number;  
}  
  
/**
 * Dispatches tasks to Unity's main thread through the existing KesherLink protocol.
 *
 * The C# counterpart (KesherLink.Tick) is subscribed to EditorApplication.update and executes
 * each incoming command synchronously on the main thread before replying with a result message.
 */
export class MainThreadDispatcher {
  /** @param link - The UnityLink instance connected to the editor. */
  constructor(private readonly link: UnityLink, private readonly options: DispatchOptions = {}) {}
  
  /** Sends a task to Unity and waits for the main-thread result. */  
  async dispatch<T = unknown>(project: string, task: MainThreadTask<T>): Promise<T> {  
    const timeoutMs = task.timeoutMs ?? this.options.defaultTimeoutMs;  
    return this.link.send<T>(project, task.cmd, task.args ?? {}, timeoutMs);  
  }  
  
  /** Queues several tasks in order, waiting for each one before sending the next. */  
  async dispatchAll<T = unknown>(project: string, tasks: ReadonlyArray<MainThreadTask<T>>): Promise<T[]> {  
    const results: T[] = [];  
    for (const task of tasks) results.push(await this.dispatch<T>(project, task));  
    return results;  
  }  
} 
