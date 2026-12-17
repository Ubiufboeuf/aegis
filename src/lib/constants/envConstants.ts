export const {
  TURSO_DATABASE_URL,
  TURSO_AUTH_TOKEN,
  LOCAL_DATABASE_URL,
  R2_BUCKET,
  R2_ENDPOINT,
  R2_ACCESS_KEY_ID,
  R2_SECRET_ACCESS_KEY,
  DB = 'prod',
  PORT = 8080
} = process.env

export const envOrigins = (process.env.ENV_ORIGINS ?? '').split(' ')
