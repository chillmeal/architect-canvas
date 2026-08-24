"""automated systems and functional subsystem persistence

Revision ID: 0004_automated_systems_fp_persistence
Revises: 0003_graph_snapshots_revisions
Create Date: 2026-08-24 00:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0004_automated_systems_fp_persistence"
down_revision: str | None = "0003_graph_snapshots_revisions"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "automated_systems",
        sa.Column("automated_system_id", sa.String(length=36), primary_key=True),
        sa.Column("name", sa.String(length=255), nullable=False),
        sa.Column("idempotency_key", sa.String(length=255), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("idempotency_key", name="uq_automated_systems_idempotency_key"),
    )
    with op.batch_alter_table("projects") as batch:
        batch.add_column(sa.Column("automated_system_id", sa.String(length=36), nullable=True))
        batch.add_column(sa.Column("idempotency_key", sa.String(length=255), nullable=True))
        batch.alter_column("repository_root", existing_type=sa.Text(), nullable=True)
        batch.create_foreign_key(
            "fk_projects_automated_system_id_automated_systems",
            "automated_systems",
            ["automated_system_id"],
            ["automated_system_id"],
        )
        batch.create_unique_constraint("uq_projects_idempotency_key", ["idempotency_key"])


def downgrade() -> None:
    with op.batch_alter_table("projects") as batch:
        batch.drop_constraint("uq_projects_idempotency_key", type_="unique")
        batch.drop_constraint("fk_projects_automated_system_id_automated_systems", type_="foreignkey")
        batch.drop_column("idempotency_key")
        batch.drop_column("automated_system_id")
        # repository_root is intentionally not forced back to NOT NULL: a downgrade after
        # creating an FP without a repository would otherwise be destructive/invalid.
    op.drop_table("automated_systems")
