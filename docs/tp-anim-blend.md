# Third-person blending and movement

## Provenance

The player-skeleton movement curves are procedural CS-like approximations, not CS2 player animation exports or retargeted first-person arms. CS2 weapon world-model clips remain separate and unchanged. First-person owners bypass the entire third-person blend; no viewmodel code is modified.

## Transitions

`ThirdPersonPoseApplier` resolves each provider into main-hand-relative coordinates, applies `MovementLayer`, then runs `PoseSmoother` before mirroring onto the actual dominant arm. Each entity has independent angles, velocities, weights, and timestamps. The exact critically damped spring uses a 20 rad/s frequency, bounded 100 ms frame steps, shortest angular paths, and endpoint-crossing protection. First appearance seeds arm angles from that player's current vanilla model with zero pose weight. Item switches retain velocity; cancellation holds the last requested angles while smoothly reducing weight to vanilla. Body yaw and head pitch offsets also fade. Equal timestamps do not advance the spring. Disconnect, entity unload, sleeping/spectating, and entering first-person owner view clear the relevant state.

Vanilla animation continues to run each frame, including while a pose fades out. The smoother never caches a shared model's vanilla pose as another player's initial state.

## Movement layer

Every provider receives the same small upper-body layer. Grounded arms get opposing walk bob proportional to clamped vanilla limb swing amount. Airborne players suppress that bob and raise their arms slightly, with a bounded additional offset based on received vertical position change (rather than remote delta movement). Landing adds a 180 ms damped settle. Crouching adds a small lowering compensation to the arms while retaining vanilla's crouched body lean. Legs and body pitch are never written: vanilla walking, crouching, jumping, and sprint leg animation remain intact.

The client `MovementLayer.apply(PoseContext, PoseFrame)` is the shared entry point. Main-source `dev.csmc.thirdperson.blend.MovementLayer.applyOffsets(...)` exposes the same pure movement curve for previews and numeric tests; `PoseFrame` is a client-independent mutable value carrier. The frozen provider `PlayerPose` is copied once into reusable scratch storage at the adapter boundary. These curves do not alter action timing, server state, or gameplay.

## Behavioural tests

Main-source JUnit tests cover spring convergence, bounded endpoints, entity isolation, target replacement and cancellation, vanilla seeding, lifecycle clearing, timestamp handling, walk amount bounds, airborne speed response, crouch compensation, and landing decay. They use synthetic `PoseFrame` values, not a production fallback provider; no client classpath change is required.
