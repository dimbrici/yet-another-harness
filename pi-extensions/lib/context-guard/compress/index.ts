/** Compressor per content kind (see ../router.ts). Each is pure and deterministic. */
import { compress as code } from "./code.ts";
import { compress as json } from "./json.ts";
import { compress as listing } from "./listing.ts";
import { compress as log } from "./log.ts";

export const COMPRESSORS = { code, json, listing, log };
