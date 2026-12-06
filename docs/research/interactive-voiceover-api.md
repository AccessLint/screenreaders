# Interactive VoiceOver API

## Recommendation

Add a callback-scoped `withVoiceOver` API to `@accesslint/voiceover`. It runs one series of VoiceOver commands in the Safari instance the library launches. Give test authors direct control over reading and moving, then build bounded search and speech collection on those primitives. Add current-item activation when its native delivery can be verified. Keep `captureVoiceOver` as the one-call transcript API and put framework-specific assertions in Playwright and Vitest. [Current SDK exports](../../packages/voiceover/src/index.ts) · [Current runner](../../packages/voiceover/native/VoiceOverUITests.swift)

The initial target is desktop Safari on the existing Apple silicon macOS 27+ and full Xcode 27+ host. The TypeScript API exposes VoiceOver commands and their evidence. XCTest delivers commands on the local Mac while the runner owns the Safari session. VoiceOver settings stay under the user’s control.

## Native capabilities

- **Available directly.** `XCUIVoiceOverService` exposes focused-item speech and moves forward, backward, into, and out of containers. Its result carries utterance text. A read samples the current item. A move returns speech from that command. Either can yield no speech, and consecutive items can produce identical text. Neither operation establishes stable cursor identity or a new live announcement. [Apple service API](https://developer.apple.com/documentation/xcuiautomation/xcuivoiceoverservice) · [Apple speech output](https://developer.apple.com/documentation/xcuiautomation/xcuivoiceoverservice/output)
- **Activation needs proof.** VO-Space performs the default action on the VoiceOver cursor’s item. The documented service has no activation method. A private XCTest `typeKey` call for the VoiceOver chord type-checks with Xcode 27.2. Before exposing it, verify that the command reaches VoiceOver and activates its cursor’s item exactly once when a different item has keyboard focus. Require a supported modifier configuration and a guard that can establish the cursor target is within the owned Safari context. Return a blocked or unsupported error when those checks cannot be satisfied. [Apple interaction commands](https://support.apple.com/en-az/guide/voiceover/cpvokys07/mac) · [XCTest keyboard input](https://developer.apple.com/documentation/xcuiautomation/xcuielement/typekey(_:modifierflags:)-9ubn)
- **Rotor and live speech need separate capabilities.** Test real rotor navigation, including category, item, and confirmed landing, with the categories available in the target. A live announcement assertion needs a verified channel for announcements emitted after the trigger, including identical repeats. Collect evidence for the VoiceOver cursor and keyboard focus independently when a test needs both. [Apple rotor guide](https://support.apple.com/guide/voiceover/voiceover-rotor-mchlp2719/mac) · [Existing agent smoke cases](https://github.com/AccessLint/voiceover-agent-skills/blob/24c7a80cf3e73377b5ee4eba8b802db26ef34c24/skills/voiceover-test/references/smoke-test.md)

## Option 1. Callback-scoped commands

```ts
type VoiceOverDirection = 'forward' | 'backward' | 'in' | 'out';

type VoiceOverSpeech =
  | {
      source: 'current-speech' | 'move';
      outcome: 'heard';
      utterance: string;
    }
  | {
      source: 'current-speech' | 'move';
      outcome: 'no-speech';
    };

interface VoiceOverSession {
  read(): Promise<VoiceOverSpeech>;
  move(direction: VoiceOverDirection): Promise<VoiceOverSpeech>;
  // Expose after the native activation checks pass.
  activate(): Promise<void>;
}

declare function withVoiceOver<T>(
  url: string | URL,
  run: (session: VoiceOverSession) => T | Promise<T>,
  options?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<T>;
```

The callback starts at the actual VoiceOver cursor once the owned Safari session is ready. The caller controls movement and can branch on each result. A controlled fixture can position the cursor at a known group and test a VoiceOver command with a distinctive outcome.

```ts
await withVoiceOver(fixtureUrl, async vo => {
  await vo.move('in');
  const result = await findBySpeech(vo, /email updates.*unchecked/i, {
    maxMoves: 12,
  });
  assert.equal(result.outcome, 'matched');

  await vo.activate();
  const after = await vo.read();
  assert.equal(after.outcome, 'heard');
  assert.match(after.utterance, /\bchecked\b/i);
});
```

This example assumes the fixture keeps the VoiceOver cursor on the checkbox after activation. `activate()` resolving means the command completed dispatch. The test verifies the effect. Report target loss before dispatch as blocked with `not-sent`. A failure after dispatch reports delivery as `sent` or `unknown` according to the evidence and ends the session.

The callback form hides launch, the desktop lock, command transport, and cleanup behind a single lifetime. It fits tests with normal JavaScript control flow and assertions. The session handle is usable only during the callback, so it fits a single deliberate test better than an agent’s independent calls.

## Option 2. Versioned scenarios

```ts
type VoiceOverStep =
  | { op: 'read' }
  | { op: 'move'; direction: VoiceOverDirection }
  | { op: 'findBySpeech'; contains: string; maxMoves: number }
  | { op: 'expectSpeech'; contains: string };

declare function runVoiceOverScenario(
  scenario: { version: 1; url: string; steps: readonly VoiceOverStep[] },
  options?: { signal?: AbortSignal },
): Promise<VoiceOverScenarioResult>;

const result = await runVoiceOverScenario({
  version: 1,
  url: fixtureUrl,
  steps: [
    { op: 'move', direction: 'in' },
    { op: 'findBySpeech', contains: 'Delivery details', maxMoves: 12 },
    { op: 'expectSpeech', contains: 'heading' },
  ],
});
```

A later `voiceover run scenario.json` could use the same input. The runner hides step validation, budget accounting, execution, evidence, and teardown. The result carries an ordered step trace and an outcome such as passed, failed, blocked, or cancelled. Scenarios can be replayed with the same explicit inputs. Adaptation during a run follows the predicates the schema defines.

## Option 3. Command lease

```ts
type VoiceOverCommand =
  | { op: 'read' }
  | { op: 'move'; direction: VoiceOverDirection }
  | { op: 'activate' };

interface VoiceOverLease {
  readonly capabilities: readonly VoiceOverCommand['op'][];
  run(request: { id: string; command: VoiceOverCommand }): Promise<VoiceOverCommandResult>;
  close(): Promise<VoiceOverCleanupResult>;
}

declare function openVoiceOver(
  url: string | URL,
  options?: { signal?: AbortSignal; idleTimeoutMs?: number },
): Promise<VoiceOverLease>;

const lease = await openVoiceOver(fixtureUrl);
try {
  const evidence = await lease.run({ id: 'step-1', command: { op: 'move', direction: 'in' } });
  // Use evidence to choose the next VoiceOver command.
} finally {
  await lease.close();
}
```

An MCP adapter could open a lease, issue `move` in one tool call, and choose the next command from returned evidence in another. The lease owns a runner, enforces idle and wall-clock deadlines, and records command dispatch and cleanup. Request IDs let the server replay a receipt within a live lease while preserving at-most-once dispatch. Unknown delivery means no retry. The caller or plugin owns explicit closure and disconnect policy.

The callback is the recommendation for TypeScript tests. Scenarios make sense when teams need to review and replay the same test input in a shell or CI. A lease is appropriate when a caller needs to branch across independent tool calls. One internal command protocol can serve all three shapes. Start with the callback and add a public scenario or lease when its consumer needs it.

## Test patterns to build first

1. **Find by speech.** `findBySpeech(vo, matcher, { maxMoves })` examines the starting observation and every allowed move, including the final one. Return matched or move-limit with the sequence of observations. A run with no usable observations is inconclusive. The result describes what was heard within the search budget.
2. **Check traversal order and groups.** `collectSpeech(vo, { direction, maxMoves })` preserves order, repeated phrases, and silence. Tests can check heading order or compare evidence before entering, inside, and after leaving a container. Keep raw speech and let adapters handle framework assertions and attachments.
3. **Check an activation’s outcome.** Find a distinct control, dispatch one actual VoiceOver activation, and observe a known focus announcement or state change on a controlled fixture. An activation receipt alone says nothing about the fixture outcome.
4. **Check rotor, dialog, and live announcement behavior when their evidence exists.** Test the rotor’s presented entries and landing position, verify dialog focus transitions using the appropriate cursor evidence, and start listening before an action when the case requires a fresh announcement. Keep these gates separate so movement and capture can ship on their verified evidence.

## Implementation and verification

1. **Share one native session.** Refactor the Safari launch, foreground guard, and restoration into a common runner mode. Keep one XCTest invocation alive across commands. Reuse the lock and private session directory. For the first version, exchange versioned request and reply files by atomic rename, with per-session and per-command IDs, one outstanding command, bounded waits, and explicit ready and cleanup receipts. Keep Xcode stdout for diagnostics. Scope dispatch to the owned Safari PID and verify the intended window context throughout the session. Invalidate the session on scope loss or a lost reply.
2. **Make cleanup part of completion.** A single lease covers both `captureVoiceOver` and interactive sessions on a desktop. Reject parallel use and late commands. On abort, callback failure, target loss, or deadline, invalidate the handle and request cooperative XCTest cleanup. Allow time to verify the initial VoiceOver enabled state and exit of the owned Safari process. Retain the lock and diagnostics when restoration is unverified. Preserve both the test failure and the cleanup failure when both occur.
3. **Verify movement and speech before expanding the API.** Use portable fake-transport tests for ready, sequencing, bounds, missing or truncated replies, cancellation, and cleanup. On a dedicated graphical Mac host, verify read, forward and backward movement, container entry and exit, repeated and silent speech, foreground loss, owned Safari teardown, and VoiceOver initially on and off. Keep Linux CI for the protocol, adapters, and packed Node tests.
4. **Prove activation on a controlled host fixture.** Place the VoiceOver cursor on control A with keyboard focus on a decoy B. Verify A’s unique effect occurs exactly once, B is unaffected, and a lost or unverifiable target blocks dispatch. Check the configured VoiceOver modifier without changing user settings. Add rotor and fresh announcement capabilities through separately verified fixtures. Use the plugin’s rotor jump, save announcement, and dialog focus-return cases as acceptance tests for any eventual migration of its interactive tools. [Existing agent smoke cases](https://github.com/AccessLint/voiceover-agent-skills/blob/24c7a80cf3e73377b5ee4eba8b802db26ef34c24/skills/voiceover-test/references/smoke-test.md)
5. **Expose the same session through adapters.** Add the callback API to Playwright and Vitest, compose framework cancellation, and await teardown. Keep the CLI’s `voiceover open <url>` path for the existing capture. Add scenario execution or a connection-bound MCP lease when tests or agents need those calling conventions.

The installed Xcode 27.2 headers confirm the documented movement and speech surface. A compile-only probe verified the Swift signatures for those operations and the candidate modifier chord. Live command delivery and evidence remain validation work.
