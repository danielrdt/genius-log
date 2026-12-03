# Radio link supervision: raw captures

Captured with the Genius Logger (`/ws/logger` of the Genius Gateway), CC1101 packets as hex.
Byte 0 is the `0x02` marker; offsets are 0-based. All times are UTC (CET = UTC+1).

Layout used here: bytes 9–12 originating module SN, 14–17 forwarding module SN, 18–21 line ID,
22 hops (15 − value), 23 sequence, 24 flags, 26 family, 27 type, 28… payload.

Test line `a31ad90b` with two radio modules: `83a7bc5f` (bc5f) and `83a7c90b` (c90b).
Detector serial numbers: `c88aa282` (bc5f, 2191690440) and `636c5984` (c90b, 2220452963), little endian in the frame.
RSSI is as measured at the gateway.

## Fault and acknowledgement (`0x00/0x00`, 36 bytes)

Byte 28 is the set mask (`0x08` fault, `0x10` muted), bytes 32–35 the detector SN (LE).

| Time | Module | RSSI | Hex |
|---|---|---|---|
| 14.11. 03:48:23 | bc5f | -90 | `02cc1803ffffffff0383a7bc5f0383a7bc5fa31ad90b0f8f4800000008000000c88aa282` |
| 14.11. 06:36:01 | bc5f | -87 | `02010503ffffffff0383a7bc5f0383a7bc5fa31ad90b0f904800000010000000c88aa282` |
| 15.11. 06:09:24 | c90b | -85 | `02f51503ffffffff0383a7c90b0383a7c90ba31ad90b0fc44800000010000000636c5984` |
| 15.11. 06:09:27 (relayed by bc5f) | c90b via bc5f | -92 | `02cc1803ffffffff0383a7c90b0383a7bc5fa31ad90b0ec44800000010000000636c5984` |

Counts over 08.–21.11.: flag `0x08` 151 frames (one burst), flag `0x10` 408 frames (three bursts). No other flag value, and no frame for a "fault cleared" transition was seen
(not when the missing module returned on 14.11. around 17:17, not after re-commissioning on 15.11. 17:36).
A second fault (c90b, 15.11. about 03:50, audible and shown by the Genius Control app) was not captured.

## Battery low, 28.11. (`0x00/0x00`)

Bytes 28–29 = set mask, bytes 30–31 = cleared mask. The acoustic readout reported an empty radio module battery (bc5f).

| Time | Content | RSSI | Hex |
|---|---|---|---|
| 28.11. 05:08:36 | `0x0004` set | -78 | `02cc1803ffffffff0383a7bc5f0383a7bc5fa31ad90b0ff44800000004000000c88aa282` |
| 28.11. 06:02:45 | `0x0004` set again | – | `02cc1803ffffffff0383a7bc5f0383a7bc5fa31ad90b0ff54800000004000000c88aa282` |
| 28.11. 06:15:24 | `0x0004` cleared | -76 | `028f1803ffffffff0383a7bc5f0383a7bc5fa31ad90b0ff64800000000000400c88aa282` |

## Supervision series and escalation

| Telegram | Time | Hex |
|---|---|---|
| `0x33/0x00` daily series (28 B, flags `0x20`, 26 repetitions per burst, not forwarded) | 17.11. 17:14:12, c90b | `02ab0103ffffffff0383a7c90b0383a7c90ba31ad90b0fd520003300` |
| `0x33/0x02` module missing (32 B, payload = SN of the missing module) | 14.11. 18:09:14, c90b | `02ab0103ffffffff0383a7c90b0383a7c90ba31ad90b0fa82400330283a7bc5f` |
| `0x11/0x00` (30 B, about 350 repetitions) | 14.11. 17:51:27, c90b | `02cc1803ffffffff0383a7c90b0383a7c90ba31ad90b0f9d48001100b608` |
| `0x11/0x01` (28 B) | 14.11. 18:11:18, c90b | `02ab0103ffffffff0383a7c90b0383a7c90ba31ad90b0fa928001101` |
| `0x33/0x01` (28 B) | 14.11. 22:43:35, c90b | `02ab0103ffffffff0383a7c90b0383a7c90ba31ad90b0fac04003301` |
| `0x22/0x00` (33 B, payload h:m:s of a free-running line clock + 16-bit day counter) | 15.11. 03:32:07, c90b | `02ab0103ffffffff0383a7c90b0383a7c90ba31ad90b0fb7080022000a14214302` |

The `0x11`, `0x22` and `0x33/0x01` frames were also relayed by the other module (hops = 1).
The series (`0x33/0x00`) is never relayed and never answered.

### Six-module line `68fd70d2`, 03.12.2026: module missing / present

Module `84ce6570` (6570, -86 dBm at the gateway) reports `841b03ef` (03ef, -36 dBm) as missing; `84ce7040` (7040) answers that it hears it.

| Telegram | Time | Module | Hex |
|---|---|---|---|
| `0x33/0x02` | 21:32:37 | 6570 | `02ab0170ffffffff7084ce65707084ce657068fd70d20fe524003302841b03ef` |
| `0x33/0x03` | 21:32:38 | 7040 | `02130070ffffffff7084ce70407084ce704068fd70d20fb024003303841b03ef` |

Round before it: `0x11/00` 21:14:52, `0x22` 21:16:21 (`002c001b00`), `0x33/01` 21:17:23 (all six modules then send their series again until 21:32), after it `0x11/01` 21:34:39.

Timeline after c90b was unscrewed (13.11. 17:18 first missed slot): `0x11/0x00` about 32 min later, `0x22` +90 s, `0x33/0x01` +60 s,
`0x33/0x02` about 50 min later, `0x11/0x01` +2 min, fault `0x00/0x00` (0x08) +2 s, roughly 10.5 h after the first missed series.

## Commissioning, 15.11. 17:36 UTC

| Telegram | Module | RSSI | Hex |
|---|---|---|---|
| `0x66/0x03` (37 B, payload = line ID + h:m:s + day counter: `00:25:11`, counter 8) | bc5f | -73 | `023a1103ffffffff0383a7bc5f0383a7bc5fa31ad90b0f9145006603a31ad90b00190b0800` |
| `0x66/0x00` probe request (28 B) | bc5f | -93 | `02ab0103ffffffff0383a7bc5f0383a7bc5fffffffff0f9220006600` |
| `0x66/0x01` probe response (32 B, payload = SN of the partner module) | c90b | -87 | `02ab0103ffffffff0383a7c90b0383a7c90bffffffff0fc52000660183a7bc5f` |

Afterwards: `0x11/0x00` from bc5f at 18:04:01, `0x33/0x01` at 18:06:35, then the daily series of both modules
(17:14 UTC every day, drifting about 8 s earlier per day).
