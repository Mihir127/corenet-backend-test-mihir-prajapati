import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Request, Response } from 'express';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('ExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message: string | string[] = 'Internal server error';
    let error = 'Internal Server Error';

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const res = exception.getResponse();
      if (typeof res === 'string') {
        message = res;
        error = exception.name;
      } else if (typeof res === 'object' && res !== null) {
        const r = res as Record<string, unknown>;
        message = (r.message as string | string[]) || exception.message;
        error = (r.error as string) || exception.name;
      }

      // 4xx are expected client-side outcomes (validation, 404, 409, etc.) —
      // log at warn so they're visible for monitoring without being treated
      // as incidents. 5xx are genuine server-side failures.
      const logLine = `${request.method} ${request.url} -> ${status} ${error}: ${JSON.stringify(message)}`;
      if (status >= 500) {
        this.logger.error(logLine, exception.stack);
      } else {
        this.logger.warn(logLine);
      }
    } else {
      this.logger.error(
        `${request.method} ${request.url} -> 500 Unhandled exception`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }

    response.status(status).json({
      statusCode: status,
      error,
      message,
      path: request.url,
      timestamp: new Date().toISOString(),
    });
  }
}
