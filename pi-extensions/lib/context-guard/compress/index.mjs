/** Compressor per content kind (see ../router.mjs). Each is pure and deterministic. */
import { compress as code } from "./code.mjs";
import { compress as json } from "./json.mjs";
import { compress as listing } from "./listing.mjs";
import { compress as log } from "./log.mjs";

export const COMPRESSORS = { code, json, listing, log };
