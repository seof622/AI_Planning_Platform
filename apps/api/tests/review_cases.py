def review_input(requirement, *, context=(), constraints=None, preference="balanced"):
    return {
        "requirement": requirement,
        "brief": {
            "context": list(context),
            "actionItems": [],
            "constraints": constraints,
            "planType": "project",
            "successCriterion": "speed",
        },
        "preference": preference,
    }


def feedback(goal, *, scores, questions=(), warnings=(), missing_information=None):
    return {
        "goal": goal,
        "clearPoints": [],
        "questions": list(questions),
        "assumptions": [],
        "warnings": list(warnings),
        "assessment": {
            axis: {
                "value": value,
                "reason": reason,
                "missingInformation": missing_information if value is None else None,
            }
            for axis, (value, reason) in scores.items()
        },
    }


REPRESENTATIVE_REVIEWS = {
    "clear": (
        review_input(
            "다음 주 금요일까지 사내 교육 1회에 필요한 강의실 예약, 강사 일정 조율, 참석 안내를 마친다.",
            context=("대상은 신입 직원 10명이며 강사와 강의실 후보가 이미 정해져 있다.",),
        ),
        feedback("신입 직원 교육 1회를 준비합니다.", scores={
            "clarity": (4, "대상, 마감일, 완료 조건이 명시됐습니다."),
            "expertise": (1, "기초적인 교육 운영 지식이 필요합니다."),
            "reasoning": (2, "강사 일정과 강의실이 확정돼야 참석 안내를 보낼 수 있습니다."),
            "scope": (2, "예약, 일정 조율, 참석 안내가 포함됩니다."),
        }),
        "balanced",
    ),
    "short-specialized": (
        review_input("PostgreSQL 주 서버를 쓰기 중단 없이 교체하는 계획", preference="speed"),
        feedback("PostgreSQL 주 서버의 무중단 교체를 계획합니다.", scores={
            "clarity": (2, "교체 목표와 제약이 주어졌으나 현재 구성이 없습니다."),
            "expertise": (3, "복제와 전환에 관한 고급 데이터베이스 운영 지식이 필요합니다."),
            "reasoning": (3, "데이터 일관성과 전환 순서를 조율해야 합니다."),
            "scope": (2, "복제 준비, 전환, 검증 단계를 포함합니다."),
        }),
        "quality",
    ),
    "long-simple": (
        review_input(
            "개인 책상의 왼쪽 서랍 하나를 오늘 20분 동안 정리한다. "
            "서랍에 있는 펜과 연필만 꺼내서 각각 한 칸에 모아 넣는다. "
            "이미 책상 위에 작은 칸막이 상자가 있고 칸은 두 개다. "
            "두 칸을 다 채울 필요는 없고 종류만 섞이지 않으면 된다. "
            "지우개와 메모지는 원래 자리에 둔다. 다른 서랍은 열지 않는다."
        ),
        feedback("서랍 한 칸의 필기구를 종류별로 정리합니다.", scores={
            "clarity": (4, "대상, 제한 시간, 완료 조건이 구체적입니다."),
            "expertise": (0, "일상적인 분류 작업입니다."),
            "reasoning": (1, "필기구를 꺼내 종류에 맞는 칸에 넣습니다."),
            "scope": (0, "서랍 한 칸의 필기구만 다룹니다."),
        }),
        "efficient",
    ),
    "conflicting-constraints": (
        review_input(
            "신입 직원 10명 전원이 참석하는 교육을 정한다.",
            constraints="대면 참석만 가능하다. 그중 3명은 교육 기간 내내 원격 참석만 가능하다.",
        ),
        feedback("신입 직원 전원이 참석할 교육 조건을 조율합니다.", scores={
            "clarity": (3, "교육 대상과 목표, 상충하는 제약이 명시됐습니다."),
            "expertise": (1, "기초적인 행사 운영 지식이 필요합니다."),
            "reasoning": (3, "전원 참석과 대면 참석 조건의 우선순위를 정해야 합니다."),
            "scope": (1, "교육 참석 방식을 한 번 결정합니다."),
        }, questions=(
            {"field": "constraints", "question": "원격 참석을 예외로 허용할 수 있나요?",
             "reason": "현재는 전원 참석과 대면 참석 조건을 동시에 충족할 수 없습니다."},
        ), warnings=("대면 참석만 가능하다는 조건과 원격 참석만 가능한 인원이 충돌합니다.",)),
        "quality",
    ),
}


BEFORE_CLARIFICATION = review_input("준비 계획 세우기")
BEFORE_FEEDBACK = feedback("준비 계획의 대상을 확인합니다.", scores={
    "clarity": (1, "준비할 대상과 원하는 결과가 명시되지 않았습니다."),
    "expertise": (None, "준비할 대상이 없어 필요한 지식을 판단하기 어렵습니다."),
    "reasoning": (None, "준비할 대상이 없어 작업 간 의존성을 판단하기 어렵습니다."),
    "scope": (None, "준비할 대상이 없어 작업 범위를 판단하기 어렵습니다."),
}, questions=(
    {"field": "context", "question": "무엇을 준비하나요?", "reason": "준비할 대상을 알아야 작업을 정할 수 있습니다."},
), missing_information="준비할 대상")

AFTER_CLARIFICATION = review_input(
    "준비 계획 세우기", context=("오늘 저녁 독서 모임에 가져갈 책 한 권을 가방에 넣는다.",),
)
AFTER_FEEDBACK = feedback("저녁 독서 모임에 가져갈 책 한 권을 챙깁니다.", scores={
    "clarity": (4, "대상, 완료 조건, 시간이 보완됐습니다."),
    "expertise": (0, "일상적으로 책을 챙기는 작업입니다."),
    "reasoning": (0, "작업 간 의존성이 없습니다."),
    "scope": (0, "책 한 권을 가방에 넣는 작업입니다."),
})
