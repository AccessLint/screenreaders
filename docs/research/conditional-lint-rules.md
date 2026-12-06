# Lint rules for multiline conditionals

## TypeScript

Biome’s `useBlockStatements` requires braces around `if`, `else if`, and `else` bodies, including a single `return` or `throw`. It also covers loop bodies. The formatter expands a nonempty inline block like `if (ready) { run(); }` across lines. A newline alone leaves the body unbraced, and Biome can put it back on the same line. The language already requires the parentheses in `if (ready)`. [Biome rule](https://biomejs.dev/linter/rules/use-block-statements/javascript/) · [Biome 2.6.10 rule source](https://github.com/biomejs/biome/blob/%40biomejs%2Fbiome%402.6.10/crates/biome_js_analyze/src/lint/style/use_block_statements.rs) · [Biome 2.6.10 `if` formatter](https://github.com/biomejs/biome/blob/%40biomejs%2Fbiome%402.6.10/crates/biome_js_formatter/src/js/statements/if_statement.rs) · [Biome 2.6.10 block formatter](https://github.com/biomejs/biome/blob/%40biomejs%2Fbiome%402.6.10/crates/biome_js_formatter/src/js/statements/block_statement.rs) · [ECMAScript `if` grammar](https://tc39.es/ecma262/multipage/ecmascript-language-statements-and-declarations.html#sec-if-statement)

The repo enables `useBlockStatements` as an error alongside the `recommended` preset, which leaves the rule off by default. `bun run lint:ts` runs `biome check` and enforces both lint and formatting. [Repo configuration](../../biome.json) · [Repo scripts](../../package.json) · [Biome rule configuration](https://biomejs.dev/linter/rules/use-block-statements/javascript/#how-to-configure) · [Biome CLI](https://biomejs.dev/reference/cli/#biome-check)

```json
{
  "linter": {
    "rules": {
      "preset": "recommended",
      "style": {
        "useBlockStatements": "error"
      }
    }
  }
}
```

Biome classifies brace insertion as an unsafe fix. The current `format:ts` command selects only plugin fixes, so it leaves a formatted unbraced body as written. The one-time migration used `bun run biome check --only=style/useBlockStatements --write --unsafe .` to fix and format 15 TypeScript files. The subsequent `bun run lint:ts` passed. [Biome fix classification](https://biomejs.dev/linter/rules/use-block-statements/javascript/) · [Biome `check` flags](https://biomejs.dev/reference/cli/#biome-check) · [Repo scripts](../../package.json)

ESLint’s `curly: ["error", "all"]` is the equivalent brace rule. ESLint Stylistic’s `brace-style` with `allowSingleLine: false` enforces line breaks in braced blocks. Its `nonblock-statement-body-position: ["error", "below"]` enforces a newline for unbraced bodies, a layout the Biome formatter can collapse. [ESLint `curly`](https://eslint.org/docs/latest/rules/curly) · [ESLint Stylistic `brace-style`](https://eslint.style/rules/brace-style) · [ESLint Stylistic `nonblock-statement-body-position`](https://eslint.style/rules/nonblock-statement-body-position)

## Swift

Swift requires braces for `if`, `else`, and `guard` bodies. The repo’s `xcrun swift-format lint --strict` passed probes for `if ready { print("yes") }` and `guard ready else { return }` with `swift-format` 6.4.4. Its enabled `NoParensAroundConditions` rule flagged redundant parentheses in `if (ready)`. [Swift branch statement grammar](https://github.com/swiftlang/swift-book/blob/main/TSPL.docc/ReferenceManual/Statements.md#branch-statements) · [swift-format `NoParensAroundConditions`](https://github.com/swiftlang/swift-format/blob/main/Documentation/RuleDocumentation.md#noparensaroundconditions) · [Repo scripts](../../package.json)

Swift’s `swift-format` exposes line-break options for surrounding syntax. Its `if` and `guard` body visitors use elective breaks after the opening brace, and the configuration API provides no switch to require those breaks. The separate `swiftformat` tool by Nick Lockwood has `wrapIfStatementBodies` enabled by default and `wrapGuardStatementBodies` as an opt-in rule. Both can be selected in a focused lint run with `swiftformat --lint --rules wrapIfStatementBodies,wrapGuardStatementBodies packages/voiceover/native packages/voiceover/test`. [swift-format configuration source](https://github.com/swiftlang/swift-format/blob/main/Sources/SwiftFormat/API/Configuration.swift) · [swift-format body formatting source](https://github.com/swiftlang/swift-format/blob/main/Sources/SwiftFormat/PrettyPrint/TokenStreamCreator.swift) · [SwiftFormat rule defaults and examples](https://github.com/nicklockwood/SwiftFormat/blob/main/Rules.md#wrapifstatementbodies) · [SwiftFormat rule selection](https://github.com/nicklockwood/SwiftFormat#rules) · [SwiftFormat lint mode](https://github.com/nicklockwood/SwiftFormat#linting)
