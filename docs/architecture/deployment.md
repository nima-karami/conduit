# Network rollout

The Cloud and the web client are deployed by hand, separately from app releases. An app release
builds and publishes Desktop and Conduit Lite. It does not change the Cloud or the web client.

- The repository has no script that deploys them and no record of which version is live. The person
  who deploys must check and note it.
- One image holds both the Cloud and the web client. The web client's files are copied from it to the
  web server as a step of their own, so they can go live after the engines are updated.
- Follow [Deploy Conduit Cloud](../../apps/cloud/deploy/README.md) to build the image, set up the
  server, and back it up. CI builds the image and runs that rehearsal, and deploys nothing.
- The install command for Conduit Lite offers the version the image was built with. A new Lite
  release reaches it only with a new image.

## Order

The deployment order is **Cloud, engines, clients**.

1. Update every Cloud relay. Older relays refuse the page identifier that lets several tabs share a device.
2. Update the engines. Each engine must understand the relay’s `senderEpoch` field before a new client sends it a frame. Older engines silently drop those frames, so calls time out.
3. Publish the web client and Desktop update. Older clients can keep using the updated relay during rollout.

For a rollback, retire the new clients first. Keep the engines and relay compatible with any open browser tabs.
