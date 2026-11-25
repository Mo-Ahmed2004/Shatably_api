function sendToDev (err , res)  {
    return res.status(err.statusCode).json({
    status: err.status,
    error: err,
    message: err.message,
    stack: err.stack
  });
}


function sendToProd (err , res)  {
    if (err.isOperational) {
    
    return res.status(err.statusCode).json({
      status: err.status,
      message: err.message
      });
    }

    //handle non-operational errors 
    return res.status(500).json({
    status: "error",
    message: "Something went wrong on our end!",
  });
}

const globalError = (err, req, res, next) => {
  err.statusCode = err.statusCode || 500;
  err.status = err.status || 'error';

  const logger = req.log || console;
  if (err.isOperational && err.statusCode < 500) {
    logger.warn({ err }, 'Operational client error');
  } else {
    logger.error({ err }, 'Server error');
  }

  if (process.env.NODE_ENV === 'development') {
    sendToDev(err, res);
  } else {
    sendToProd(err, res);
  }
};

export default globalError;