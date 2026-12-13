/**
 * 派生请求的“代际门”（Stage 3 §三-D）。
 *
 * 目标：成功 / 失败 / 取消 / 参数变化 / 配置切换之后，旧请求的任何迟到消息都必须被丢弃，
 * 且不得改写界面状态。实现上只维护一个自增代际和一个在途令牌：
 *
 *   - begin()  开始新一轮派生，代际 +1，返回本轮令牌 {generation, requestId}；
 *   - cancel() 使代际失效（在途结果全部作废），返回新的代际值；
 *   - isCurrent(token) 仅当代际与 requestId 同时匹配当前令牌时返回 true。
 *
 * 纯函数式、不接触 DOM 与 Worker，因此可在 Node 中直接单元测试。
 */
export function createDeriveGate() {
  let generation = 0;
  let requestId = 0;
  let active = null;

  return {
    /** 开始新一轮派生；同一时刻只允许一个在途令牌。 */
    begin() {
      generation += 1;
      requestId += 1;
      active = { generation, requestId };
      return { generation, requestId };
    },
    /** 使所有在途结果作废（不重置计数器，避免代际回绕后被旧消息命中）。 */
    cancel() {
      generation += 1;
      active = null;
      return generation;
    },
    /** 迟到消息判定：代际或 requestId 任一不同即为迟到。 */
    isCurrent(token) {
      if (!active || !token) return false;
      if (typeof token.generation !== "number" || typeof token.requestId !== "number") return false;
      return token.generation === active.generation && token.requestId === active.requestId;
    },
    snapshot() {
      return {
        generation,
        requestId,
        active: active ? { generation: active.generation, requestId: active.requestId } : null,
      };
    },
  };
}
