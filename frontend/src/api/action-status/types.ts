/** An action a page may ask the server about before the user presses its control, as the server names it */
export type ActionName = 'sync_now'

/** Whether one action is open to the signed-in user */
export type ActionStatus = {
  open: boolean

  /** The sentence the server's refusal of the same action gives, shown as it is. Null while the action is open */
  reason: string | null

  /** When the action opens again, where the server knows it. Null while open and when no time is known */
  reopens_at: string | null
}

/** The server's answer for each action asked about */
export type ActionStatuses = {
  actions: Partial<Record<ActionName, ActionStatus>>
}
