# Spec: Project Issue Intake Listing

### Scenario: Help advertises intake listing
- WHEN `aidevos --help` is executed
- THEN stdout includes `aidevos intakes <projectId>` and the process exits with code `0`

### Scenario: Missing project identifier is rejected locally
- WHEN `aidevos intakes` is executed without a project identifier
- THEN stderr is exactly `Usage: aidevos intakes <projectId>`, no request is made, and the process exits with code `2`

### Scenario: OK response is printed as JSON
- WHEN `aidevos intakes project-42` calls `GET ${baseUrl}/api/v1/projects/project-42/issue-intakes` with `headers()` and receives an OK JSON response
- THEN stdout contains that response JSON and the process exits with code `0`

### Scenario: Non-OK response remains machine-readable
- WHEN `aidevos intakes project-42` receives a non-OK JSON response from the issue-intakes endpoint
- THEN stdout contains that response JSON and the process exits with code `1`
