from sqlalchemy import text

from app.database import get_engine


FEEDBACK_REPORT = text("""
    WITH confirmations AS (
        SELECT
            review.recommendation ->> 'policyVersion' AS policy_version,
            decision.selected_model,
            decision.selected_model = review.recommendation ->> 'model' AS accepted,
            run.result_id,
            feedback.rating
        FROM planning_decisions AS decision
        JOIN planning_reviews AS review ON review.id = decision.review_id
        JOIN projects AS project ON project.id = decision.project_id
        LEFT JOIN ai_execution_runs AS run
            ON run.confirmation_id = decision.id
            AND run.kind = 'generation' AND run.status = 'succeeded'
        LEFT JOIN LATERAL (
            SELECT rating
            FROM planning_quality_evaluations
            WHERE result_id = run.result_id AND source = 'user' AND criteria_version = 'user-quality-v1'
            ORDER BY created_at DESC, id DESC
            LIMIT 1
        ) AS feedback ON true
        WHERE decision.kind = 'confirmation'
            AND review.recommendation ->> 'model' IS NOT NULL
            AND review.recommendation ->> 'policyVersion' IS NOT NULL
            AND project.title NOT LIKE 'Review AI Smoke %'
            AND project.title NOT LIKE 'Review Integration E2E %'
            AND project.title NOT LIKE 'Editing E2E %'
    )
    SELECT policy_version, selected_model, count(*) AS confirmed,
        count(*) FILTER (WHERE accepted) AS accepted,
        count(result_id) AS generated, count(rating) AS rated,
        avg(rating) AS average_rating
    FROM confirmations
    GROUP BY GROUPING SETS ((policy_version), (policy_version, selected_model))
    ORDER BY policy_version, selected_model NULLS FIRST
""")


def main() -> None:
    with get_engine().connect() as connection:
        rows = connection.execute(FEEDBACK_REPORT).all()

    print("# Planning feedback from use\n")
    if not rows:
        print("No eligible confirmations yet. Run this report again after using the planning workflow.")
        return

    print("| Policy | Selected model | Accepted / confirmed | Generated | Rated | Mean satisfaction / 5 |")
    print("| --- | --- | ---: | ---: | ---: | ---: |")
    for row in rows:
        model = row.selected_model or "All models"
        share = row.accepted / row.confirmed
        rating = f"{row.average_rating:.2f}" if row.average_rating is not None else "—"
        print(f"| {row.policy_version} | {model} | {row.accepted}/{row.confirmed} ({share:.1%}) | "
              f"{row.generated} | {row.rated} | {rating} |")


if __name__ == "__main__":
    main()
