# Genius telegrams: overview with confidence

Status: 14.11.2026 (updated 18.11.). Basis: logger captures from 08.–18.11.2026 and the protocol documentation of the
Genius Gateway (`genius-gateway/docs/reverse-engineering/protocol-analysis.md`).
Test setup: line `a31ad90b` with two radio modules (`83a7bc5f`, `83a7c90b`), later a second line `68fd70d2` with six modules. Times are UTC.

## Layout (base frame, 27 bytes)

| Byte | Content |
|---|---|
| 0 | `0x02` (start byte of Genius telegrams) |
| 1–2 | Rem-TX (remaining transmit time, decreases with every repetition) |
| 9–12 | Org SN (radio module that created the telegram) |
| 14–17 | Fwd SN (radio module that sent it last; differs from Org SN when forwarded) |
| 18–21 | Line ID |
| 22 | Hops (15 − value) |
| 23 | Sequence number of the sender |
| 24 | Flags (meaning unknown, constant per telegram type) |
| 26 | Family (`0x00`, `0x11`, `0x22`, `0x33`, `0x55`, `0x66`) |
| 27 | Type within the family |

Every telegram is sent many times in a row (wake-up of the sleeping receivers).

## Confidence

- **High**: described in the documentation and confirmed in the captures, or observed repeatedly and unambiguously.
- **Medium**: observed repeatedly, the interpretation is plausible but not proven.
- **Low**: rarely observed, the function is a guess.

## Telegrams

| Fam/Type | Length | Flags | Reps (heard) | Forwarded | Function | Confidence | Rationale |
|---|---|---|---|---|---|---|---|
| `0x66/0x03` | 37 B | 0x45 | 294–309 | yes (hops 1 seen) | **Alarm Line Commissioning**: commission a line. Payload: line ID + 5 bytes (h:m:s of the line clock + 16-bit day counter, e.g. `173a063c02` on 08.11., `0330010400` on 11.11., `00190b0800` on 15.11.) | High | Documentation and 4 commissioning runs. |
| `0x66/0x00` | 28 B | 0x20 | 22–26 | no | **CommissioningProbe Request**: "who is within direct range?" during commissioning, line ID `ffffffff` | High | Documentation, seen from both modules on 11.11. |
| `0x66/0x01` | 32 B | 0x20 | 23–24 | no | **CommissioningProbe Response**: reply to the request, payload = SN of the requester | High | Documentation, first seen on 11.11. (one per module). |
| `0x55/0x06` | 28 B | 0x40 | 754 (08.11.) | no | **ConfigCheckProbe Request** (signal probe / line termination test) | High | Documentation; source `837dd2a8` (probably the gateway, not verified). |
| `0x55/0x08` | 36 B | 0x23 | 402 (08.11.) | no | **ConfigCheckProbe Response**: every radio module answers once per sweep | High | Documentation, replies from 8 modules. |
| `0x00/0x00` | 36 B | 0x48 | 151, 408 | yes according to the documentation (not verifiable here) | **Status change** (alarm start/stop is the alarm bit): set mask / cleared mask, see below. Observed: `0x08` = **radio link fault**, `0x10` = **muted**, `0x04` = **battery low**. Detector (bytes 32–35, LE) `c88aa282` = 2191690440 = serial number of the smoke detector "1.OG links Flur" (confirmed by the user) | High | Genius Control (screenshot 14.11.): 04:48 "Störung der Funkvernetzung" and 07:35 "quittiert", both for radio module 2208808031 (= bc5f, the reporting module). This matches start field 0x08 (03:48:23 UTC) and 0x10 (06:36:01 UTC). The values 0x08/0x10 are not documented and do not match the radio state mask of the acoustic readout (where `RadioLinkError` would be 0x40). Control only names the reporting module; the missing one (c90b) is only in `0x33/0x02`. |
| `0x33/0x00` | 28 B | 0x20 | 26 | **no** (never, 10 days) | **Daily series** per module, about 6–8 bursts about 2 min apart, starting at 00:03 of the line clock (17:15 UTC on the test line) | Medium–High | Observed daily since 08.11., no replies. The documentation (`acoustic-readout.md`, radio switch mask bit 3 `RadioLinkSupervision`) mentions "periodic link-supervision heartbeats"; Genius Control reported the failure of c90b as a radio link supervision fault. That exactly this series is the heartbeat is not proven. |
| `0x33/0x01` | 28 B | 0x04 | 26 (+12 relayed) | yes (hops 1 on 08.11.) | unknown; came after 0x11/0x22 during commissioning and after a module failure | Low | 5 observations. |
| `0x33/0x02` | 32 B | 0x24 | 10–20 | unknown | **Fault report "module missing"**: payload = SN of the missing module (`83a7c90b`) | Medium | 3 observations after failures; the second one 2 min before the fault. |
| `0x33/0x03` | 32 B | 0x24 | 1–24 | yes | **"Module present"**: answer to a `0x33/0x02` report, payload = SN of the module the sender hears (`841b03ef`). First seen 03.12.2026 on the six-module line, 1 s after the report, from another module than the reporter (the reporter could not hear the module, a third one could) | Medium | 1 observation. Anticipated by the gateway source (`HPT_MODULE_PRESENT`). |
| `0x11/0x00` | 30 B | 0x48 | 308–361 | yes (hops 1) | unknown; long burst with `b608`, seen after commissioning and on failure | Low | 7 observations; the payload is always the same. |
| `0x11/0x01` | 28 B | 0x28 | 11 | unknown | unknown; 2 s before the fault on 14.11. | Low | 2 observations. |
| `0x22/0x00` | 33 B | 0x08 | 23 | yes (hops 1 on 11.11.) | unknown; follows every 0x11 after exactly 92 s (not always received, missing on 15.11.). 5 payload bytes: time h:m:s of a free-running line clock + 16-bit day counter (see below) | Low (function), Medium (payload) | 6 observations; e.g. `0026390600` = 00:38:57, counter 6. |
| `0x00/0x04` | 29 B | – | – | yes (documentation) | **Line test start/stop** | High (documentation) | Did not appear in our captures. |

## Status change telegram (`0x00/0x00`, 36 B)

Bytes 28–29: flags that became **set** (u16 LE). Bytes 30–31: flags that were **cleared** (u16 LE). Bytes 32–35: smoke detector SN (LE).
Bit names as used by the Genius Gateway (`GeniusDeviceStatus.h`). They differ from the radio state mask of the acoustic readout.

| Bit | Meaning | Evidence |
|---|---|---|
| `0x0001` | alarm (set = start, cleared = stop) | documented |
| `0x0002` | device fault | gateway source only |
| `0x0004` | battery low | observed 28.11. (hallway module bc5f, acoustic readout: radio module battery empty): set 05:08 and again 06:02 UTC, cleared 06:15 UTC |
| `0x0008` | radio link fault | observed; a "cleared" was never received, not even after re-commissioning |
| `0x0010` | fault muted | observed after pressing the button |
| `0x0020` | dismounted | gateway source only |

## Relations

- **Notation:** `0xNN/MM` are the two raw bytes 26 and 27 of the frame (both are transmitted). Calling them "family" and "type" is our convention (also used in the gateway source); it is not known whether the device treats them as two fields or as one 16-bit message ID. The same type value occurs in several families (`0x00/00`, `0x33/00`, `0x66/00`), so only both bytes together (plus the length) identify a telegram.
- **Supervision round (six-module line, 03.12.2026, UTC):** a module (6570, the farthest from the gateway at -86 dBm) missed the series of another one (03ef) → 31 min later `0x11/00` (21:14:52), `0x22` +89 s, `0x33/01` roll call +62 s, then all six modules send their series again (21:17–21:32), `0x33/02` naming 03ef (21:32:37), `0x33/03` from 7040 for 03ef (+1 s), `0x11/01` (21:34:39). On the test line the same round repeats about 5 h apart and, after the third round, the reporting module raises the fault (29.11.: `0x11/01` at 03:52:48, fault 2 s later). Whether the "present" answer prevents the fault is open (prediction: third round about 06:55 UTC).

- **Commissioning:** `0x66/0x03` → probe request (`0x66/0x00`) → probe response (`0x66/0x01`, payload = SN of the partner module) → on Pro modules with supervision enabled, 26–47 min later `0x11` (from the module that did not start the commissioning), `0x22` 90 s later and `0x33/0x01`, then the daily series starts. Observed, not explained.
- **Daily series:** `0x33/0x00` per module, not forwarded, no reply. The modules presumably only check whether they hear the series of the others.
- **Recovery:** after a fault (c90b/bc5f, 14./15.11.) both modules stayed silent, even after c90b was screwed back in. Only re-commissioning on 15.11. 17:36 UTC brought the daily series back (3 days without fault afterwards). So the line does not recover by itself.
- **Quiet hours (user, confirmed):** between 21:00 and 07:00 CET the LED and the fault indication are off. The fault telegram (0x08) still arrives at 04:48 CET, the beeping and the acknowledgement only follow after 07:00 CET (07:36 on 14.11., 07:09 on 15.11.). So some module or detector must know the local time.
- **Failure of a module (c90b, 13./14.11.):** missed slot 17:18 → `0x11` → `0x22` → `0x33/0x01` → `0x33/0x02` (SN of the missing module) → after about 10.5 h `0x00/0x00` start field 0x08 (fault, beeping) → acknowledgement `0x00/0x00` start field 0x10.

## Clock, counter and drift of the series

Observed (08.–18.11.), interpretation uncertain.

- **Line clock in `0x22` and `0x66/0x03`:** the payload starts with hour, minute, second of a free-running clock, followed by a 16-bit day counter (LE). The clock is not local time: its zero point (00:00:00) is at 17:11:59 UTC on line `a31ad90b` and at 20:34:53 UTC on `68fd70d2`, identical for all modules of a line and constant across all commissioning runs (08., 11., 13., 15.11.). `66/03`: `a31ad90b00190b0800` on 15.11. 17:36 UTC = 00:25:11, counter 8.
- **Day counter:** increments by 1 when the line clock reaches 00:00. Test line 4 (11.11.), 6 (13.11.), 7 (14.11.), 8 (15.11.); new line 7 (14.11.). The `0x22` of 15.11. 03:32 UTC (fault) contained 579 (= 572 on 08.11. plus 7 day changes), i.e. a second, older counter. The origin of the common counter value 7 of both lines on 14.11. is unclear; the operating time of the detectors since about 07.11. is conceivable.
- **Series start:** the daily series starts at 00:03 of the line clock (17:15 UTC on the test line, 20:37 UTC on the new line).
- **Drift:** the series start moves about 8 s earlier per day, linear and almost identical on both lines (test line 17:15:25 → 17:15:16 → 17:15:08 on 08.–10.11. and 17:14:12 → 17:14:04 on 17./18.11.; new line 20:37:42 → :34 → :26 on 15.–17.11.). Commissioning does not reset the drift. Over 10 years this would be about 8 hours, so it cannot be the clock used for the quiet hours.

Explanations for the drift (open):
1. The series runs on its own software timer with a period slightly below 24 h (about 86392 s); the RTC for the quiet hours is independent. In favour: almost identical drift on both lines.
2. Deliberately wandering transmit time so that several installations do not always transmit at the same time.
3. A rare resynchronisation (e.g. weekly or monthly) that did not occur in 10 days. Then the series start would jump back at some point; this needs several weeks of recording.

## Second radio protocol (not Genius)

| Type | Length | Function | Confidence |
|---|---|---|---|
| `0x0E` | 26 B | Query hub → device, hub `0136cceb` | Medium |
| `0x0C` | 26/42/58 B | Reply device → hub | Medium |
| `0x14` | 15 B | Beacon of the hub about every 6 min | Medium |

Payload encrypted (high entropy), vendor and purpose unconfirmed. No connection to Genius.

## Open questions

- Meaning of the flags (byte 24) and of the 5 payload bytes of `0x66/0x03`.
- Function of `0x11`, `0x22`, `0x33/0x01` and `0x11/0x01` (see the supervision round above for the order; the roles are interpretations).
- Whether the `0x33/0x03` answer stops the escalation (no fault after the first round on 03.12.).
- Whether `0x33/0x02` and the fault (`0x00/0x00`, 0x08) are forwarded (needs a line with at least 3 modules).
- Whether the interpretation of the daily series as radio link supervision is right (counter-check: after a module was screwed back in, the line stayed silent until re-commissioning).
- Why single bursts of the series are missing (seq 92, 93, 95, 142, 143, 145 on 12.11.). On 16. and 18.11. only 2–4 of about 6 bursts of c90b/bc5f arrived; both modules reach the gateway at −87 to −88 dBm, i.e. at the edge of the range. The logger was stable during that time.
- Why the fault telegram (0x08) at 03:50 UTC on 15.11. is missing although the detector beeped and the app showed the fault (no gap in the archive; until 15.11. 14:08 UTC an nginx timeout disconnected the logger every minute).
- Where the modules get the local time for the quiet hours (no telegram found), and whether the drift of the series is ever reset.
