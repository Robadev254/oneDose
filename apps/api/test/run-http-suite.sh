#!/usr/bin/env bash
set -euo pipefail

case "${1:-}" in
  identity) database_variable=ONEDOSE_IDENTITY_TEST_DATABASE_URL ;;
  registration) database_variable=ONEDOSE_REGISTRATION_TEST_DATABASE_URL ;;
  scheduling) database_variable=ONEDOSE_SCHEDULING_TEST_DATABASE_URL ;;
  ehr) database_variable=ONEDOSE_EHR_TEST_DATABASE_URL ;;
  pharmacy) database_variable=ONEDOSE_PHARMACY_TEST_DATABASE_URL ;;
  billing) database_variable=ONEDOSE_BILLING_TEST_DATABASE_URL ;;
  diagnostics) database_variable=ONEDOSE_DIAGNOSTICS_TEST_DATABASE_URL ;;
  inpatient) database_variable=ONEDOSE_INPATIENT_TEST_DATABASE_URL ;;
  inventory) database_variable=ONEDOSE_INVENTORY_TEST_DATABASE_URL ;;
  tech) database_variable=ONEDOSE_TECH_TEST_DATABASE_URL ;;
  security) database_variable=ONEDOSE_SECURITY_TEST_DATABASE_URL ;;
  *) printf '%s\n' "Choose the identity, registration, scheduling, EHR, pharmacy, billing, diagnostics, inpatient, inventory, tech, or security test suite." >&2; exit 2 ;;
esac

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
if [[ -n ${!database_variable:-} ]]; then
  exec node --test "$script_dir/$1.test.mjs"
fi

pg_bin=$(pg_config --bindir)
database_name="onedose_$1_test"
temp_cluster=$(mktemp -d "${TMPDIR:-/tmp}/onedose-$1.XXXXXX")
cleanup() {
  if [[ -d "$temp_cluster/data" ]]; then
    "$pg_bin/pg_ctl" -D "$temp_cluster/data" -m fast stop >/dev/null 2>&1 || true
  fi
  rm -rf -- "$temp_cluster"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

db_port=$(node --input-type=module -e 'import { createServer } from "node:net"; const server = createServer(); server.listen(0, "127.0.0.1", () => { console.log(server.address().port); server.close(); });')
test_password=$(node --input-type=module -e 'import { randomBytes } from "node:crypto"; console.log(randomBytes(32).toString("hex"));')
(umask 077; printf '%s\n' "$test_password" > "$temp_cluster/password")
"$pg_bin/initdb" -D "$temp_cluster/data" -U onedose_test --auth-local=trust --auth-host=scram-sha-256 --pwfile="$temp_cluster/password" --encoding=UTF8 --no-locale >/dev/null
"$pg_bin/pg_ctl" -D "$temp_cluster/data" -l "$temp_cluster/postgres.log" -o "-h 127.0.0.1 -p $db_port -k '$temp_cluster'" -w start >/dev/null
"$pg_bin/createdb" -h "$temp_cluster" -p "$db_port" -U onedose_test "$database_name"
export "$database_variable=postgresql://onedose_test:$test_password@127.0.0.1:$db_port/$database_name"
node --test "$script_dir/$1.test.mjs"
