import { readFileSync } from "node:fs";
import path from "node:path";

// No network: every remote or local image is a small synthetic canvas, and the
// agent cutouts are synthetic too. 1091 has a face box, 9999 has none, and
// 8888 has no cutout at all (falls back to the square avatar).
jest.mock("../src/utilities/canvas/remoteImage.js", () => {
  const { createCanvas } = jest.requireActual("@napi-rs/canvas");
  const art = () => {
    const canvas = createCanvas(40, 40);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#888";
    ctx.fillRect(0, 0, 40, 40);
    return canvas;
  };
  return { loadImageCached: jest.fn(async () => art()), loadImageAsync: jest.fn(async () => art()) };
});
jest.mock("../src/utilities/zzz/agentCutout.js", () => {
  const { createCanvas } = jest.requireActual("@napi-rs/canvas");
  const figure = () => {
    const canvas = createCanvas(300, 450);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#c9a";
    ctx.fillRect(40, 20, 220, 430);
    return canvas;
  };
  return {
    agentInfo: () => ({ name: "X", color: "#88aacc" }),
    agentName: (id: string) => `Agent ${id}`,
    agentCutout: jest.fn(async (id: string) => {
      if (id === "8888") return null;
      return { image: figure(), faceX: 0.5, face: id === "1091" ? [0.5, 0.3, 0.25] : null };
    }),
  };
});

import { drawDeadlyCard } from "../src/utilities/zzz/deadlyCard";
import { drawShiyuCard } from "../src/utilities/zzz/shiyu/card";
import { CARD, placeArt, shortName, teamSlabs } from "../src/utilities/zzz/recordCard";

const DIR = path.resolve("previews", "record-cards");
const deadly = () => JSON.parse(readFileSync(path.join(DIR, "deadly-p49.json"), "utf8"));
const shiyu = () => JSON.parse(readFileSync(path.join(DIR, "shiyu-history.json"), "utf8")).entries[0].data;
const size = (png: Buffer) => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) });
const avatar = (id: number) => ({ id, element_type: 203, sub_element_type: 0, rank: 0, role_square_url: "x" });

jest.setTimeout(60_000);

describe("record cards", () => {
  it("draws the Deadly Assault card 1280 wide", async () => {
    const png = await drawDeadlyCard("tw", deadly(), { previous: { period: 48, score: 100 } });
    expect(size(png).width).toBe(CARD.width);
  });

  it("is taller with the extreme section than without it", async () => {
    const withExtreme = size(await drawDeadlyCard("tw", deadly()));
    const without = size(await drawDeadlyCard("tw", { ...deadly(), hard_list: [], has_hard: false }));
    expect(withExtreme.height).toBe(without.height + CARD.label + CARD.row + CARD.sectionGap);
  });

  it("collapses each empty section to one message row", async () => {
    const data = { ...deadly(), list: [], hard_list: [], has_hard: false };
    expect(size(await drawDeadlyCard("en", data)).height).toBe(CARD.header + CARD.label + CARD.empty + CARD.pad);
  });

  it("draws teams of fewer than three, agents without a face box or without a cutout", async () => {
    const data = deadly();
    data.list = [{ ...data.list[0], avatar_list: [avatar(1091)] }, { ...data.list[1], avatar_list: [avatar(9999), avatar(8888)] }];
    data.hard_list = [{ ...data.hard_list[0], avatar_list: [] }];
    const png = await drawDeadlyCard("kr", data);
    expect(size(png).width).toBe(CARD.width);
  });

  it("draws the Shiyu Defense card 1280 wide, also with short teams", async () => {
    expect(size(await drawShiyuCard("tw", shiyu())).width).toBe(CARD.width);
    const data = shiyu();
    const fifth = data.hadal_info_v2.fitfh_layer_detail ?? data.hadal_info_v2.fifth_layer_detail;
    if (fifth?.layer_challenge_info_list?.[0]) fifth.layer_challenge_info_list[0].avatar_list = [avatar(9999)];
    expect(size(await drawShiyuCard("jp", data)).width).toBe(CARD.width);
  });

  it("shortens long names", () => {
    expect(shortName("雨果·維拉德")).toBe("雨果");
    expect(shortName("Hugo Vlad", true)).toBe("Hugo");
    expect(shortName("Soldier 0 - Anby", true)).toBe("Soldier 0");
    expect(shortName("Soldier 11")).toBe("Soldier 11");
    expect(shortName("Astra Yao")).toBe("Astra Yao");
  });

  it("places art so it always covers its slab", () => {
    const slabs = [...teamSlabs(40, 0, CARD.team), ...teamSlabs(40, 0, 510)];
    const images = [{ width: 300, height: 900 }, { width: 900, height: 400 }, { width: 600, height: 600 }];
    const faces = [null, [0.1, 0.05, 0.1], [0.9, 0.95, 0.4], [0.5, 0.4, 0.3]] as const;
    for (const s of slabs)
      for (const image of images)
        for (const face of faces) {
          const { left, top, dw, dh } = placeArt(image, face, 0.5, s);
          expect(left).toBeLessThanOrEqual(s.x + 1e-6);
          expect(top).toBeLessThanOrEqual(s.y + 1e-6);
          expect(left + dw).toBeGreaterThanOrEqual(s.x + s.w + s.slant - 1e-6);
          expect(top + dh).toBeGreaterThanOrEqual(s.y + s.h - 1e-6);
        }
  });
});
