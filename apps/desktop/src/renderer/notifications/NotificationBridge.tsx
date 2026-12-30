import { useNavigate } from "@tanstack/react-router"
import { useEffect, useRef, useState } from "react"
import { z } from "zod"
import { useTranslate } from "../i18n/language"
import { useTRPCClient } from "../trpc/react"
import { notificationActivationSchema } from "./activation"
import { navigateToAgent } from "./agentNavigation"
import { NOTIFICATION_SOUND_IDS, type NotificationSoundId, playNotificationSound } from "./sounds"
import { WindowNotice } from "./WindowNotice"

function isSoundId(value: unknown): value is NotificationSoundId {
  return typeof value === "string" && NOTIFICATION_SOUND_IDS.includes(value as NotificationSoundId)
}

/**
 * App-lifetime renderer endpoint for notification clicks and custom sounds.
 * Native banners stay silent; this bridge owns sound playback so every platform
 * uses the same bundled sound and focus suppression.
 */
export function NotificationBridge() {
  const t = useTranslate()
  const client = useTRPCClient()
  const navigate = useNavigate()
  const [deliveryError, setDeliveryError] = useState<{ message: string; id: number } | null>(null)
  const errorSequence = useRef(0)
  const activationSequence = useRef(0)

  useEffect(() => {
    const activation = client.notifications.onActivation.subscribe(undefined, {
      onData: (raw) => {
        const parsed = notificationActivationSchema.safeParse(raw)
        if (!parsed.success) {
          console.error("Ignored invalid notification activation", parsed.error)
          return
        }
        const target = parsed.data
        activationSequence.current += 1
        const notificationId = `${target.type}-${activationSequence.current}`
        if (target.type === "agent") {
          navigateToAgent(navigate, target, notificationId)
          return
        }
        if (target.type === "experiment") {
          void navigate({ to: "/projects/$projectId", params: { projectId: target.projectId } })
          return
        }
        if (target.type === "terminal") {
          void navigate({
            to: "/projects/$projectId",
            params: { projectId: target.projectId },
            search: {
              notificationId,
              notificationKind: "terminal",
              notificationSessionId: target.sessionId,
              notificationWorkspaceId: target.workspaceId,
              notificationLabel: target.label,
            },
          })
          return
        }
        void navigate({
          to: "/automations",
          search: {
            notificationId,
            notificationWorkflowId: target.workflowId,
            notificationRunId: target.runId,
          },
        })
      },
      onError: (error) => console.error("Notification activation subscription failed", error),
    })
    const sound = client.notifications.onSound.subscribe(undefined, {
      onData: (event) => {
        if (!isSoundId(event.sound)) {
          console.error("Ignored invalid notification sound", event)
          return
        }
        void playNotificationSound(event.sound, { suppressed: document.hasFocus() }).then(
          (result) => {
            if (result.status === "failed") {
              console.error("Notification sound delivery failed", result.error)
            }
          },
        )
      },
      onError: (error) => console.error("Notification sound subscription failed", error),
    })
    const deliveryErrors = client.notifications.onDeliveryError.subscribe(undefined, {
      onData: (raw) => {
        const parsed = z.object({ message: z.string().min(1) }).safeParse(raw)
        if (!parsed.success) {
          console.error("Ignored invalid notification delivery error", parsed.error)
          return
        }
        console.warn("Native notification delivery failed", parsed.data.message)
        errorSequence.current += 1
        setDeliveryError({ message: parsed.data.message, id: errorSequence.current })
      },
      onError: (error) => console.error("Notification error subscription failed", error),
    })

    return () => {
      activation.unsubscribe()
      sound.unsubscribe()
      deliveryErrors.unsubscribe()
    }
  }, [client, navigate])

  if (!deliveryError) return null
  return (
    <WindowNotice
      key={deliveryError.id}
      message={`${t("Native notification unavailable:")} ${deliveryError.message}`}
      role="alert"
      testId="notification-delivery-error"
      dismissLabel={t("Dismiss notification delivery error")}
    />
  )
}
