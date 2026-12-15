import type { Platform } from "../types";
import { auth } from "./auth";
import { camera } from "./camera";
import { geo } from "./geo";
import { net } from "./net";
import { recorder } from "./recorder";

/** 网页版的平台实现（销售端页面只通过它碰定位、相机、录音、本机存储） */
export const platform: Platform = { geo, camera, recorder, net, auth };
