// Emergency: email codes aren't arriving (SES down, an admin lost their inbox)
// and nobody can sign in to the website. Run on the server, from the
// drivingschool folder:
//
//   node scripts/enablePasswordLogin.js
//
// Turns website username + password login back on (no restart needed). Turn
// it off again in App Settings → Website login once email works.
import dotenv from "dotenv";
import mysql from "mysql2/promise";

dotenv.config();

const conn = await mysql.createConnection({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
});
try {
  await conn.query(
    "INSERT INTO app_settings (`key`, value, label, updated_at) VALUES ('website_password_login', 'true', 'Website password login', NOW()) ON DUPLICATE KEY UPDATE value = 'true', updated_at = NOW()");
  console.log("Website password login is ON. Admins can sign in with username + password again.");
} finally {
  await conn.end();
}
