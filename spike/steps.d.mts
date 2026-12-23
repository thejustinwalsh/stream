import type { TreeOperation } from './connection.mjs'
/** Opt into the checked, pure step(value, tick, parameter) i32 module interface. */
export const integerSteps: Readonly<{ 'step.i32.v1': TreeOperation; 'step.i32.v2': TreeOperation }>
/** Fixed Wasm-backed signed integer column for connectTree or a live room. */
export function createStepBuffer(capacity: number): Int32Array
