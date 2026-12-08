import pg from 'pg'

const TARGET_DB = 'kobo_e2e_flow_audit'
const DEFAULT_PG_ADMIN_URL = 'postgresql://kobo:kobo@127.0.0.1:5433/postgres'

const connectionUrl = process.env.PG_ADMIN_URL ?? DEFAULT_PG_ADMIN_URL
const client = new pg.Client({ connectionString: connectionUrl })

await client.connect()

try {
  const existingResult = await client.query(
    'SELECT datname FROM pg_database WHERE datname = $1',
    [TARGET_DB],
  )

  if (existingResult.rowCount === 0) {
    await client.query(`CREATE DATABASE "${TARGET_DB}"`)
    console.log(`CREATED ${TARGET_DB}`)
  } else {
    console.log(`EXISTS ${TARGET_DB}`)
  }

  const databasesResult = await client.query(
    'SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname',
  )
  const databaseNames = databasesResult.rows.map((row) => row.datname)
  console.log('DBS:', databaseNames.join(', '))
} finally {
  await client.end()
}
