#!/bin/bash
set -u
API=https://api.render.com/v1
H="Authorization: Bearer $RENDER_API_KEY"
REPO="https://github.com/kianfarnima589/kashf"
BRANCH="freebuff/7b9c38e8a18ddb513cf080ac"
NAME="kashf-bar"

OWNER=$(curl -s -H "$H" "$API/owners" | python3 -c "import sys,json;d=json.load(sys.stdin);print(d[0]['owner']['id'])")
echo "owner=$OWNER"

SVC=$(curl -s -H "$H" "$API/services?limit=100" | python3 -c "
import sys,json
d=json.load(sys.stdin)
for it in d:
    s=it.get('service',{})
    if s.get('name')=='$NAME': print(s['id'])
")
if [ -z "$SVC" ]; then
  echo "creating service..."
  BODY=$(python3 - <<PY
import json
print(json.dumps({
 "type":"web_service","name":"$NAME","ownerId":"$OWNER",
 "repo":"$REPO","branch":"$BRANCH","autoDeploy":"yes",
 "serviceDetails":{"env":"docker","plan":"free","region":"frankfurt",
   "healthCheckPath":"/","envSpecificDetails":{"dockerfilePath":"./Dockerfile"}}
}))
PY
)
  SVC=$(curl -s -X POST -H "$H" -H "Content-Type: application/json" -d "$BODY" "$API/services" \
    | python3 -c "import sys,json;d=json.load(sys.stdin);print(d.get('service',{}).get('id',''))")
fi
echo "service=$SVC"
[ -z "$SVC" ] && exit 1

LAST=$(curl -s -H "$H" "$API/services/$SVC/deploys?limit=1" | python3 -c "import sys,json;d=json.load(sys.stdin);print(d[0]['deploy']['id'] if d else '')")
echo "deploy=$LAST"
for i in $(seq 1 60); do
  ST=$(curl -s -H "$H" "$API/services/$SVC/deploys/$LAST" | python3 -c "import sys,json;d=json.load(sys.stdin)['deploy'];print(d['status'], d.get('finishedAt'))")
  echo "status: $ST"
  case "$ST" in
    live*) break;;
    build_failed*|canceled*|deactivated*) echo FAILED; exit 1;;
  esac
  sleep 10
done
curl -s -H "$H" "$API/services/$SVC" | python3 -c "import sys,json;d=json.load(sys.stdin);print('URL:',d['service']['serviceDetails'].get('url'))"
