# Network rollout

The deployment order is **Cloud, engines, clients**.

1. Update every Cloud relay. Older relays refuse the page identifier that lets several tabs share a device.
2. Update the engines. Each engine must understand the relay’s `senderEpoch` field before a new client sends it a frame. Older engines silently drop those frames, so calls time out.
3. Publish the web client and Desktop update. Older clients can keep using the updated relay during rollout.

For a rollback, retire the new clients first. Keep the engines and relay compatible with any open browser tabs.
