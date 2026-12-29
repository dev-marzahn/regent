export const refusedSignIn = (message, status) => Object.assign(new Error(message), { status });
