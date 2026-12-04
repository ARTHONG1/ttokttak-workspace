/** 생기부 나이스 입력: 세특, 행발 and 창체 typed into the NEIS grid (names in core/registry.ts) */
import type { Feature } from '../../core/feature'
import { featureInfo } from '../../core/registry'
import { runRecord } from './run'

export const neisRecord: Feature = { ...featureInfo('neis-record')!, run: runRecord }
