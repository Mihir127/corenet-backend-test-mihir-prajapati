import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { Request, Response } from 'express';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';

/**
 * Application/request log: logs every inbound HTTP request once it completes,
 * with method, path, status code, duration, and the authenticated user (if
 * any). This is the "Service/Application Log" half of the logging
 * requirement — the "Error Log" half is handled by HttpExceptionFilter,
 * which logs everything that gets thrown.
 *
 * Deliberately does NOT write to the database — request-volume logging on
 * every single call would add a write on the hot path of every request. It
 * goes to Winston (console + logs/combined.log) instead. Business-significant
 * events (booking created, service deleted, etc.) are separately persisted
 * via AuditService, which is the durable, queryable trail.
 */
@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const httpContext = context.switchToHttp();
    const request = httpContext.getRequest<Request & { user?: { id: string } }>();
    const response = httpContext.getResponse<Response>();
    const { method, originalUrl } = request;
    const start = Date.now();

    return next.handle().pipe(
      tap({
        next: () => {
          const duration = Date.now() - start;
          const userId = request.user?.id ?? 'anonymous';
          this.logger.log(`${method} ${originalUrl} ${response.statusCode} +${duration}ms user=${userId}`);
        },
        error: (err: Error) => {
          const duration = Date.now() - start;
          const userId = request.user?.id ?? 'anonymous';
          this.logger.warn(`${method} ${originalUrl} FAILED +${duration}ms user=${userId} (${err.message})`);
        },
      }),
    );
  }
}
