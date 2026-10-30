class customError extends Error {
    constructor (message , statusCode){
        super(message);
        this.statusCode = statusCode;
        this.status = statusCode >=400 && statusCode<=499 ? 'fail' : 'error';
        this.isOperational = true;
    };
}

export default customError;