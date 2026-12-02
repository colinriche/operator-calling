// Next 16: eslint-config-next ships flat configs (the FlatCompat bridge crashed
// with "Converting circular structure to JSON"), and `next lint` is gone, so
// `npm run lint` runs ESLint directly.
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // React Compiler rules new in eslint-plugin-react-hooks 7 (setState in an
    // effect, impure render). The existing code predates them; reworking those
    // components is its own change, so they warn rather than fail lint.
    rules: {
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/purity": "warn",
    },
  },
  globalIgnores([".next/**", "out/**", "build/**", "coverage/**", "next-env.d.ts"]),
]);
