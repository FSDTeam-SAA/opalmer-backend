import fs from 'fs';
import { ErrorRequestHandler } from 'express';
// import config from '../app/config';
import { ZodError } from 'zod';
import { TErrorSources } from '../interface/error';
import handleZodError from '../errors/handleZodError';
import handleValidationError from '../errors/handleValidationError';
import handleCastError from '../errors/handleCastErrror';
import handleDuplicateError from '../errors/handleDuplicateKeyError';
import AppError from '../errors/AppError';
import { MulterError } from 'multer';
// import { TErrorSources } from '../app/interface/error';
// import handleZodError from '../app/errors/handleZodError';
// import handleValidationError from '../app/errors/handleValidationError';
// import handleCastError from '../app/errors/handleCastErrror';
// import handleDuplicateError from '../app/errors/handleDuplicateKeyError';
// import AppError from '../app/errors/AppError';

const setErrorDetails = (simplifiedError: {
  statusCode: number;
  message: string;
  errorSources: TErrorSources;
}) => {
  return {
    statusCode: simplifiedError.statusCode,
    message: simplifiedError.message,
    errorSources: simplifiedError.errorSources,
  };
};

// 14-2,3


export const globalErrorHandler: ErrorRequestHandler = (
  err,
  req,
  res,
  // eslint-disable-next-line no-unused-vars, @typescript-eslint/no-unused-vars
  next,
) => {
  // A request that fails after multer saved its upload must not leave the
  // temp file behind in uploads/.
  const uploaded = [req.file, ...(Array.isArray(req.files) ? req.files : Object.values(req.files ?? {}).flat())];
  for (const file of uploaded) {
    if (file?.path) fs.promises.rm(file.path, { force: true }).catch(() => undefined);
  }
  // setting default values
  let statusCode = 500;
  let message = 'An unexpected error occurred';

  let errorSources: TErrorSources = [
    {
      path: '',
      message: 'Something went wrong',
    },
  ];

  if (err instanceof MulterError) {
    statusCode = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    message = err.code === 'LIMIT_FILE_SIZE'
      ? 'The attachment is too large. Choose a smaller file.'
      : err.code === 'LIMIT_UNEXPECTED_FILE'
        ? 'Unexpected attachment field or too many files.'
        : 'Unable to accept these attachments. Check the number and size of files.';
    errorSources = [{ path: err.field ?? '', message }];
  } else if (err instanceof ZodError) {
    const simplifiedError = handleZodError(err);
    ({ statusCode, message, errorSources } = setErrorDetails(simplifiedError));
  } else if (err?.name === 'ValidationError') {
    // Mongoose validation error
    const simplifiedError = handleValidationError(err);
    ({ statusCode, message, errorSources } = setErrorDetails(simplifiedError));
  } else if (err?.name === 'CastError') {
    // Mongoose cast error
    const simplifiedError = handleCastError(err);
    ({ statusCode, message, errorSources } = setErrorDetails(simplifiedError));
  } else if (err?.code === 11000) {
    // duplicate key error mongoose
    const simplifiedError = handleDuplicateError(err);
    ({ statusCode, message, errorSources } = setErrorDetails(simplifiedError));
  } else if (err instanceof AppError) {
    // APPError handle custom
    statusCode = err?.statusCode;
    message = err?.message;
    errorSources = [
      {
        path: '',
        message: err.message,
      },
    ];
  } else if (err instanceof Error) {
    //default error pattern
    message = err?.message;
    errorSources = [
      {
        path: '',
        message: err.message,
      },
    ];
  }

  return res.status(statusCode).json({
    success: false,
    message,
    errorSources,
    // error: err,
    // stack: config.NODE_ENV === 'production' ? null : err.stack,
  });
};
