import { RepeatLimiter, messageShape } from "../src/utilities/shared/repeatLimiter";

describe("log repeat limiter", () => {
  function setup(limit = 3) {
    let clock = 0;
    const printed: string[] = [];
    const limiter = new RepeatLimiter({ limit, windowMs: 60 * 60_000, now: () => clock });
    const log = (scope: string, level: string, ...args: unknown[]) => {
      if (limiter.allow(scope, level, args, (text) => printed.push(`${level}:${text}`))) printed.push(`${level}:${args.join(" ")}`);
    };
    return { limiter, printed, log, advance: (ms: number) => { clock += ms; } };
  }

  it("strips long ids but keeps short codes distinct", () => {
    expect(messageShape(["用戶 123456789012345678 帳號 #0 已跳過"])).toBe(messageShape(["用戶 987654321098765432 帳號 #0 已跳過"]));
    expect(messageShape(["retry", "a1B2c3D4e5F6g7H8i9J0kk", "Missing Access"])).toBe(messageShape(["retry", "Zz9Yy8Xx7Ww6Vv5Uu4Tt3s", "Missing Access"]));
    expect(messageShape(["HTTP=429"])).not.toBe(messageShape(["HTTP=500"]));
    expect(messageShape(["retcode=-100"])).not.toBe(messageShape(["retcode=-10001"]));
  });

  it("prints the first N of a shape, then one summary with the count when the window ends", () => {
    const { limiter, printed, log, advance } = setup(3);
    for (let i = 0; i < 10; i++) log("自動簽到", "warn", `用戶 ${100000000000000000 + i} 帳號 #0 已跳過`);
    expect(printed).toHaveLength(3);
    advance(60 * 60_000);
    limiter.sweep();
    expect(printed).toHaveLength(4);
    expect(printed[3]).toContain("7 則");
    expect(printed[3]).toContain("帳號 #0 已跳過");
    expect(limiter.size).toBe(0);
  });

  it("counts different shapes, scopes and levels separately", () => {
    const { printed, log } = setup(1);
    log("a", "error", "boom one");
    log("a", "error", "boom two");
    log("b", "error", "boom one");
    log("a", "warn", "boom one");
    log("a", "error", "boom one");
    expect(printed).toEqual(["error:boom one", "error:boom two", "error:boom one", "warn:boom one"]);
  });

  it("starts a new window after the old one ends and reports the old count first", () => {
    const { printed, log, advance } = setup(1);
    log("s", "error", "x");
    log("s", "error", "x");
    advance(60 * 60_000);
    log("s", "error", "x");
    expect(printed[0]).toBe("error:x");
    expect(printed[1]).toContain("1 則");
    expect(printed[2]).toBe("error:x");
  });

  it("limit 0 disables limiting and never emits summaries", () => {
    const { limiter, printed, log } = setup(0);
    for (let i = 0; i < 50; i++) log("s", "error", "same");
    limiter.flush();
    expect(printed).toHaveLength(50);
  });

  it("flush reports open windows", () => {
    const { limiter, printed, log } = setup(1);
    log("s", "warn", "y");
    log("s", "warn", "y");
    limiter.flush();
    expect(printed[1]).toContain("1 則");
  });
});
