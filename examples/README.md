# Examples

This directory keeps small TypeScript examples for the main SDK flows.

- [integration-flows.ts](./integration-flows.ts) shows:
  - sandbox merchant registration plus demo payment-session simulation
  - webhook signature verification with a secret rotation window
  - x402 paid-resource retry using the built-in helpers

The file is intentionally copy-paste friendly. Replace the placeholder
environment variables with your own values and wire the functions into your app
or test harness.
