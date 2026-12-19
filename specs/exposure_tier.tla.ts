import { classifyExposureTier } from "../telemetry/protocol/exposure-tier.ts";

type Target =
  ".env" | ".ssh/id_rsa" | "tests/fixtures/fake.env.example" | "src/app.ts";
type Head = "cat" | "bun";
type Sub = "" | "test";

let lastTier: "compromise" | "test_fixture_warning" | null = null;
let hadSensitiveTarget = false;

export const classify = (
  primary: Target,
  secondary: Target,
  head: Head,
  sub: Sub,
  isFixtureMatch: boolean,
): void => {
  const targets = primary === secondary ? [primary] : [primary, secondary];
  lastTier = classifyExposureTier({
    targets,
    commandHead: head,
    commandSub: sub,
    isFixtureMatch,
  });
  hadSensitiveTarget =
    targets.includes(".env") || targets.includes(".ssh/id_rsa");
};

export const sensitiveNeverDowngraded = (): boolean =>
  !hadSensitiveTarget || lastTier === "compromise";

export const validTier = (): boolean =>
  lastTier === null ||
  lastTier === "compromise" ||
  lastTier === "test_fixture_warning";
