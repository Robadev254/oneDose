# OneDose project documentation

| Document | Use it to |
| --- | --- |
| [Local setup](local-setup.md) | Start OneDose on your laptop, sign in, and troubleshoot startup. |
| [Product requirements](product-requirements.md) | Agree on users, scope, workflows, and acceptance criteria. |
| [Technical requirements](technical-requirements.md) | Implement services, contracts, access rules, and operational guarantees. |
| [Application flow](application-flow.md) | Trace screens, handoffs, statuses, and alternate paths. |
| [Design brief](design-brief.md) | Design the staff workspaces and future patient experiences. |
| [Database schema](database-schema.md) | Understand tables, relationships, provenance, and migration rules. |
| [Implementation plan](implementation-plan.md) | Plan the remaining modules and define release gates. |
| [Phase review](phase-review.md) | Check what the delivered phases support and identify remaining work. |
| [HMS comparison](hms-comparison.md) | Compare OneDose workflows with other systems and review the priorities for improvement. |
| [Security review](security-review.md) | Track all 20 requested controls and their verification status. |
| [AWS deployment](aws-deployment.md) | Set up the staff app, private PostgreSQL, SES recovery email, and a public site on Amplify Hosting. |
| [AWS pilot handoff](aws-pilot-handoff.md) | Resume the deployed pilot and see which workflows have been verified. |
| [Automatic AWS pilot deployment](aws-pilot-autodeploy.md) | Build and deploy pushes to main after GitHub Actions checks pass. |
| [Production runbook](production-runbook.md) | Prepare and verify the HTTPS and database deployment. |

The [system design](1dose-system-design.md) contains the deeper workflow research and screen inventory. The [interactive screen atlas](1dose-workspaces.html) is the visual reference, including separate Laboratory and Radiology roles and two diagnostic walkthroughs and the admission-to-discharge walkthrough. The original specifications and design assets are in [docs1](../docs1/files). Numbered [SQL migrations](../apps/api/migrations) and runnable [API tests](../apps/api/test) describe current behavior.
