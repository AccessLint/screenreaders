# Blank lines before returns and between conditionals in Biome

**Biome 2.6.10 leaves both blank-line decisions to the author.** Its configuration schema and rule catalog have no built-in statement-padding option. In a TypeScript probe, `biome check` accepted the same function with or without a blank line before `return` and between sibling `if` statements. `biome format --write` preserved both versions. [Biome 2.6.10 schema](https://biomejs.dev/schemas/2.6.10/schema.json) · [Lint rule catalog](https://biomejs.dev/linter/rules/) · [Statement-list formatter](https://github.com/biomejs/biome/blob/%40biomejs%2Fbiome%402.6.10/crates/biome_js_formatter/src/js/lists/statement_list.rs)

## Conditional branches and return expressions

- **Adjacent `if` statements** are separate statements in the same block, so a padding rule can insert a blank line between them. **`else if` and `else`** belong to the same conditional. In the probe, Biome formatted braced branches as `} else if (...) {` and `} else {` even when the input had a blank line before `else`. [Biome’s `if` formatter](https://github.com/biomejs/biome/blob/%40biomejs%2Fbiome%402.6.10/crates/biome_js_formatter/src/js/statements/if_statement.rs)
- **Before `return`** means before the entire statement. A line break immediately after the `return` keyword makes it a bare return through automatic semicolon insertion. For a wrapped expression, keep the opening parenthesis on the same line as `return`. [ECMAScript return statement](https://tc39.es/ecma262/multipage/ecmascript-language-statements-and-declarations.html#sec-return-statement) · [Automatic semicolon insertion](https://tc39.es/ecma262/multipage/ecmascript-language-lexical-grammar.html#sec-automatic-semicolon-insertion)

## Community plugin

Biome lists `biome-plugin-padding` as a third-party option. Its bundled rule requires padding before a `return` with a preceding sibling, as well as after import groups and directive prologues. For just the two requested cases, use these entries in `biome-padding.jsonc`. [Biome’s community plugin listing](https://biomejs.dev/guides/plugins/#community-plugins) · [Plugin configuration](https://github.com/Alexandrsv/biome-plugin-padding#custom-rules)

```json
[
  { "prev": "*", "next": "return", "blankLine": "always" },
  { "prev": "if", "next": "if", "blankLine": "always" }
]
```

In a temporary project, `biome-plugin-padding` 0.4.2 worked with Biome 2.6.10 and the recommended preset. `bun run biome-padding generate` wrote a GritQL rule and pointed `biome.json` at it. `biome check --write` added both blank lines, and the next check passed. The formatter alone left missing padding as written, so enforcement uses `biome check` or `biome lint`. Adding this option to the worktree would introduce a dev dependency and a generated rule. The plugin's CLI requires Node.js 20 or newer. [Plugin release](https://www.npmjs.com/package/biome-plugin-padding/v/0.4.2) · [Plugin usage and requirements](https://github.com/Alexandrsv/biome-plugin-padding)
