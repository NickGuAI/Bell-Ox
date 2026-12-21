import type { Metadata } from './types'
import { configuration } from '@/configuration'
import { loadOptionalIntegration } from './optionalIntegration'

export interface PushToken {
    id: string
    token: string
    createdAt: number
    updatedAt: number
}

// Keep the forwarding API independent of Expo's declarations and installation.
export interface PushNotificationMessage {
    to: string | string[]
    [field: string]: unknown
}

export type SessionNotificationKind = 'done' | 'permission' | 'question'
export interface SessionNotification {
    kind: SessionNotificationKind
    metadata: Metadata | null | undefined
    data?: Record<string, any>
}

export interface PushNotificationService {
    fetchPushTokens(): Promise<PushToken[]>
    sendPushNotifications(messages: PushNotificationMessage[]): Promise<void>
    sendToAllDevices(title: string, body?: string, data?: Record<string, any>): void
    sendSessionNotification(params: SessionNotification): void
}

export function getSessionNotificationTitle(kind: SessionNotificationKind): string {
    switch (kind) {
        case 'done': return "It's ready!"
        case 'permission': return 'Permission request'
        case 'question': return 'Clarification needed'
    }
}

export function getSessionNotificationBody(metadata: Metadata | null | undefined): string {
    const summaryText = metadata?.summary?.text?.trim()
    if (summaryText) return summaryText
    const path = metadata?.path?.trim()
    if (!path) return 'Session'
    const segments = path.split(/[\\/]/).filter(Boolean)
    return segments[segments.length - 1] || 'Session'
}

export function getSessionNotificationCopy(
    kind: SessionNotificationKind,
    metadata: Metadata | null | undefined
): { title: string; body: string } {
    return { title: getSessionNotificationTitle(kind), body: getSessionNotificationBody(metadata) }
}

/** Compatibility facade. The default distribution contains no push transport. */
export class PushNotificationClient implements PushNotificationService {
    private service: PushNotificationService | undefined

    constructor(private readonly token: string, private readonly baseUrl: string = configuration.serverUrl) {}

    private enabledService(): PushNotificationService | undefined {
        if (process.env.BELLOX_PUSH_NOTIFICATIONS !== '1') return undefined
        if (!this.service) {
            const Service = loadOptionalIntegration<new (token: string, baseUrl: string) => PushNotificationService>(
                'BELLOX_LEGACY_PUSH_MODULE', 'PushNotificationClient'
            )
            this.service = new Service(this.token, this.baseUrl)
        }
        return this.service
    }

    async fetchPushTokens(): Promise<PushToken[]> {
        return this.enabledService()?.fetchPushTokens() ?? []
    }

    async sendPushNotifications(messages: PushNotificationMessage[]): Promise<void> {
        await this.enabledService()?.sendPushNotifications(messages)
    }

    sendToAllDevices(title: string, body?: string, data?: Record<string, any>): void {
        this.enabledService()?.sendToAllDevices(title, body, data)
    }

    sendSessionNotification(params: SessionNotification): void {
        this.enabledService()?.sendSessionNotification(params)
    }
}

export function createPushNotificationClient(token: string, baseUrl: string): PushNotificationClient {
    return new PushNotificationClient(token, baseUrl)
}
