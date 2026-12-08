declare module 'fastify' {
  interface FastifyRequest {
    currentUserId: string;
    currentSessionId: string;
  }

  interface FastifyContextConfig {
    public?: boolean;
  }
}

export {};
