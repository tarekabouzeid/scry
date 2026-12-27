{{- define "scry.fullname" -}}
{{ .Release.Name }}-scry
{{- end -}}

{{- define "scry.labels" -}}
app.kubernetes.io/name: scry
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "scry.secretName" -}}
{{- if .Values.existingSecret -}}
{{ .Values.existingSecret }}
{{- else -}}
{{ include "scry.fullname" . }}-secrets
{{- end -}}
{{- end -}}

{{- define "scry.postgresSecretName" -}}
{{- .Values.postgres.existingSecret | default (printf "%s-postgres" (include "scry.fullname" .)) -}}
{{- end -}}

{{/* Nothing Scry runs needs root, extra capabilities or a new privilege. */}}
{{- define "scry.podSecurity" -}}
runAsNonRoot: true
seccompProfile:
  type: RuntimeDefault
{{- end -}}

{{- define "scry.containerSecurity" -}}
allowPrivilegeEscalation: false
capabilities:
  drop: ["ALL"]
{{- end -}}

{{/*
The bundled Postgres's connection string comes from its own Secret. The
app's Secret is listed after it, so a DATABASE_URL set there wins.
*/}}
{{- define "scry.apiEnvFrom" -}}
- configMapRef:
    name: {{ include "scry.fullname" . }}-config
{{- if .Values.postgres.enabled }}
- secretRef:
    name: {{ include "scry.postgresSecretName" . }}
{{- end }}
- secretRef:
    name: {{ include "scry.secretName" . }}
{{- end -}}
