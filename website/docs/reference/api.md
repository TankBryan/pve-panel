---
title: API
sidebar_position: 2
---

Customer endpoints (session required):

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/vms` | List own servers with live status |
| GET | `/api/vms/:vmid` | Detail: specs and status |
| GET | `/api/vms/:vmid/ips` | IP addresses of a running server (`null` if they can't be read). Can take a few seconds when the QEMU guest agent doesn't answer |
| PUT | `/api/vms/:vmid/name` | Rename the server in the panel only (`{ name }`, up to 80 characters; empty restores the original name) |
| GET | `/api/vms/:vmid/status` | Live CPU (share of the assigned cores) and memory, polled by the server page every 3 seconds |
| POST | `/api/vms/:vmid/power/:action` | `start`, `shutdown`, `reboot`, `stop` |
| GET | `/api/vms/:vmid/rrd?timeframe=hour` | Usage graphs (`hour`, `day`, `week`, `month`) |
| GET/POST | `/api/vms/:vmid/snapshots` | List / create (limited by `MAX_SNAPSHOTS`) |
| POST | `/api/vms/:vmid/snapshots/:name/rollback` | Roll back |
| DELETE | `/api/vms/:vmid/snapshots/:name` | Delete |
| POST | `/api/vms/:vmid/console` | Create a one-time console session |
| GET (ws) | `/api/console/:session` | Console websocket |
| GET | `/api/tasks/:upid` | Progress of a task this user started |
| GET | `/api/account` | Whether the user may create servers, limits and usage |
| GET | `/api/templates` | Images the user can create servers from |
| POST | `/api/vms` | Create a server (runs in the background) |
| DELETE | `/api/vms/:vmid` | Delete a server the customer created (must be stopped) |
| GET | `/api/vpn` | VPN status and the customer's devices |
| POST | `/api/vpn/devices` | Add a device; returns the config and QR code (only time the key is shown) |
| DELETE | `/api/vpn/devices/:id` | Remove a device |
| GET/POST/DELETE | `/api/vms/:vmid/tailscale` | Tailscale status / connect (auth key, mode, name) / disconnect |
| POST | `/api/auth/2fa/verify`, `/api/auth/2fa/setup`, `/api/auth/2fa/activate` | Second sign-in step: code, or forced setup |
| GET/POST | `/api/account/password` | Whether you have a panel password / change it (`currentPassword`, `newPassword`) |
| POST | `/api/password/forgot` | Email a reset link (no session; same answer for every address) |
| POST | `/api/password/reset/check`, `/api/password/reset` | Reset link: check it, set the new password (no session) |
| GET/POST | `/api/account/2fa`, `…/setup`, `…/activate`, `…/disable`, `…/recovery-codes` | Manage your own 2FA |

Admin endpoints (admin port, admin session required): `GET/POST /api/admin/users`,
`PATCH/DELETE /api/admin/users/:id`, `GET /api/admin/vms`,
`PUT/DELETE /api/admin/vms/:vmid`, `PUT /api/admin/vms/:vmid/note` (`{ note }`, up to 5000 characters; empty removes it), `POST /api/admin/vms/:vmid/power/:action`,
`DELETE /api/admin/vms/:vmid/server`, `GET /api/admin/users/:id/deletion-plan`,
`GET /api/admin/tasks/:upid`, `GET /api/admin/templates`,
`PUT/DELETE /api/admin/templates/:vmid`, `GET /api/admin/vpn`,
`DELETE /api/admin/vpn/devices/:id`, `POST /api/admin/vpn/sync`, `GET /api/admin/audit`,
`GET /api/admin/setup-check` (last result), `POST /api/admin/setup-check/run`,
`PUT /api/admin/setup-check/settings`.
