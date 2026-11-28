// 在页面上下文执行 page-script 里的 op（复用同一套选择器与抽取逻辑）。
//
// 注意：pageOp 会被 .toString() 注入页面，因此它不能引用外部作用域；
// 这里只是把选择器和参数一起序列化过去。

import { pageOp } from './page-script.mjs';
import { SEL } from './selectors.mjs';

export async function runPageOp(cdp, op, arg = {}) {
  const code = `(${pageOp.toString()})(${JSON.stringify(SEL)}, ${JSON.stringify(op)}, ${JSON.stringify(arg)})`;
  return cdp.eval(code);
}
