// Fixed-content scheduled notifications never depend on a provider or model session.
// Destination and originating chat are host-captured at creation, not model parameters.
export function scheduledCodexDelivery(outbox) {
  return {
    prepareDelivery: async context => {
      const route = await outbox.route();
      if (!/^[a-zA-Z0-9_-]{1,100}$/.test(context?.sessionId || '')) throw new Error('INVALID_SOURCE');
      return { ...route, sourceSessionId: context.sessionId };
    },
    deliver: async (task, requestId) => {
      const route = task.deliveryRoute;
      if (!route?.threadId || !route?.sessionId || !route?.sourceSessionId) throw new Error('INVALID_DELIVERY_ROUTE');
      return outbox.enqueue(route.sourceSessionId, { request_id: requestId, message: task.text },
        { taskId: task.id, expectedRoute: route });
    },
    deliveryStatus: async task => {
      const receipt = await outbox.read(outbox.path(task.delivery.requestId));
      const route = task.deliveryRoute;
      if (receipt.sender !== 'Pupu' || receipt.threadId !== route.threadId || receipt.sessionId !== route.sessionId ||
          receipt.taskId !== task.id || receipt.sourceSessionId !== route.sourceSessionId) throw new Error('DELIVERY_ROUTE_MISMATCH');
      return receipt.status;
    },
  };
}
