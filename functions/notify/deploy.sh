#!/bin/bash
# Cloud Shell에서 실행: 알림 함수를 서울 지역에 올리고 주소를 보여줘요
cd "$(dirname "$0")"
gcloud services enable cloudfunctions.googleapis.com cloudbuild.googleapis.com run.googleapis.com artifactregistry.googleapis.com --quiet
gcloud functions deploy notify --gen2 --runtime=nodejs22 --region=asia-northeast3 --source=. --entry-point=notify \
  --trigger-http --allow-unauthenticated --memory=256Mi --max-instances=3 --quiet > ~/deploy.log 2>&1
echo "EXIT=$?"
tail -n 25 ~/deploy.log
echo "URL=$(gcloud functions describe notify --gen2 --region=asia-northeast3 --format='value(serviceConfig.uri)' 2>/dev/null)"
