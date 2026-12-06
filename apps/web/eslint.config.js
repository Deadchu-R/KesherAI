// TEMPORARY probe (deleted after the test): does ESLint 9.39 pick up a config file
// next to the linted files, or only the one at the repository root?
export default {
  rules: {
    "no-restricted-syntax": ["error", { selector: "Identifier", message: "NESTED-CONFIG-ACTIVE" }],
  },
};
