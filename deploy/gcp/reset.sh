#!/usr/bin/env bash
# Fresh start: DELETES ALL DATA for one customer (masters, transactions, users, files records),
# then creates the company again with a single owner login. Configuration (roles, workflow rules,
# chart of accounts, number series, settings) is recreated from defaults.
#   PROJECT_ID=my-project deploy/gcp/reset.sh demo
source "$(dirname "$0")/common.sh"
source "$(dirname "$0")/company-prompts.sh"

echo "This deletes EVERYTHING in the ${CUSTOMER} database and cannot be undone"
echo "(Cloud SQL point-in-time recovery can still restore it for 7 days)."
read -r -p "Type the customer name (${CUSTOMER}) to continue: " confirm
[[ "$confirm" == "$CUSTOMER" ]] || { echo "Cancelled. Nothing was changed."; exit 1; }
ask_company

secret_put "${NAME}-bootstrap-admin-password" "$ADMIN_PASSWORD"; unset ADMIN_PASSWORD
gc secrets add-iam-policy-binding "${NAME}-bootstrap-admin-password" --member "serviceAccount:${SA}" --role roles/secretmanager.secretAccessor >/dev/null
IMG="$(gc run services describe "${NAME}-api" --region "$REGION" --format 'value(spec.template.spec.containers[0].image)' | sed 's#/api:#/migrate:#')"

# Validates first, then wipes every table, recreates the company and gives the first user the owner role.
JS='const {PrismaClient}=require("./generated/client");
const {bootstrapCompany,readBootstrapEnv}=require("./dist/seed/bootstrap.js");
const {validateGstin}=require("@mahisys/domain");
(async()=>{
  const input=readBootstrapEnv(process.env);
  const g=validateGstin(input.gstin); if(!g.valid) throw new Error("GSTIN is not valid: "+g.reason);
  if(input.adminPassword.length<12) throw new Error("password too short");
  const p=new PrismaClient();
  const rows=await p.$queryRawUnsafe("SELECT tablename FROM pg_tables WHERE schemaname=$1 AND tablename<>$2","public","_prisma_migrations");
  await p.$executeRawUnsafe("TRUNCATE "+rows.map(r=>"\""+r.tablename+"\"").join(", ")+" RESTART IDENTITY CASCADE");
  const r=await bootstrapCompany(p,input);
  const has=await p.role_assignment.count({where:{user_id:r.adminId,role_code:"owner"}});
  if(!has) await p.role_assignment.create({data:{company_id:r.companyId,user_id:r.adminId,role_code:"owner",plant_id:null}});
  console.log(JSON.stringify({level:"info",msg:"fresh start done",fiscalYear:r.fiscalYear}));
  await p.$disconnect();
})().catch(e=>{console.error(JSON.stringify({level:"fatal",msg:"reset failed",error:e.message}));process.exit(1);});'

gc run jobs deploy "${NAME}-reset" --region "$REGION" --image "$IMG" \
  --service-account "$SA" --set-cloudsql-instances "$CONN" --max-retries 0 --task-timeout 600s \
  --command node --args "^~~^-e~~${JS}" \
  --set-secrets "DATABASE_URL=${NAME}-database-url:latest,BOOTSTRAP_ADMIN_PASSWORD=${NAME}-bootstrap-admin-password:latest" \
  --set-env-vars "$(company_env)"
if ! gc run jobs execute "${NAME}-reset" --region "$REGION" --wait; then
  echo; echo "Reset failed. Reason:"; job_logs "${NAME}-reset"; exit 1
fi
gc run jobs delete "${NAME}-reset" --region "$REGION"
gc secrets delete "${NAME}-bootstrap-admin-password"
echo
echo "Done. All data removed. Sign in as ${ADMIN_EMAIL} (owner) with the password you typed."
