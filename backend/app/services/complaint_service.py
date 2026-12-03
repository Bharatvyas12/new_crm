from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, and_
from sqlalchemy.orm import selectinload
from app.models.complaint import Complaint, ComplaintCategory, ComplaintComment, ComplaintStatus, ComplaintVisibility
from app.schemas.complaint import ComplaintCreate, ComplaintStatusUpdate, CommentCreate
from app.exceptions import NotFoundError, ForbiddenError
from datetime import datetime, timezone
import uuid


class ComplaintService:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def get_categories(self) -> list[ComplaintCategory]:
        result = await self.db.execute(
            select(ComplaintCategory).where(ComplaintCategory.is_active == True)
        )
        return result.scalars().all()

    async def create_complaint(
        self, employee_id: uuid.UUID, data: ComplaintCreate
    ) -> Complaint:
        complaint = Complaint(
            category_id=data.category_id,
            raised_by=employee_id,
            subject=data.subject,
            description=data.description,
            visibility=data.visibility,
            status=ComplaintStatus.OPEN.value,
        )
        self.db.add(complaint)
        await self.db.flush()
        return complaint

    async def get_complaint(self, complaint_id: uuid.UUID) -> Complaint:
        result = await self.db.execute(
            select(Complaint)
            .where(Complaint.id == complaint_id)
            .options(selectinload(Complaint.comments))
        )
        complaint = result.scalars().first()
        if not complaint:
            raise NotFoundError("Complaint", str(complaint_id))
        return complaint

    async def get_complaint_for_actor(
        self,
        complaint_id: uuid.UUID,
        actor_employee_id: uuid.UUID | None,
        is_admin: bool = False,
    ) -> dict:
        complaint = await self.get_complaint(complaint_id)
        if not is_admin:
            is_owner = actor_employee_id is not None and str(complaint.raised_by) == str(actor_employee_id)
            is_public = complaint.visibility == ComplaintVisibility.PUBLIC.value
            if not (is_owner or is_public):
                raise ForbiddenError("You do not have permission to view this complaint")

        visible_comments = [
            {
                "id": c.id,
                "complaint_id": c.complaint_id,
                "author_id": c.author_id,
                "content": c.content,
                "is_internal": c.is_internal,
                "created_at": c.created_at,
            }
            for c in (complaint.comments or [])
            if is_admin or not c.is_internal
        ]

        return {
            "id": complaint.id,
            "category_id": complaint.category_id,
            "raised_by": complaint.raised_by,
            "subject": complaint.subject,
            "description": complaint.description,
            "status": complaint.status,
            "visibility": complaint.visibility,
            "resolved_at": complaint.resolved_at,
            "resolution_note": complaint.resolution_note,
            "created_at": complaint.created_at,
            "updated_at": complaint.updated_at,
            "comments": visible_comments,
        }

    async def list_complaints(
        self,
        employee_id: uuid.UUID | None = None,
        is_admin: bool = False,
        status: str | None = None,
        skip: int = 0,
        limit: int = 50,
    ) -> dict:
        query = select(Complaint)
        count_query = select(func.count(Complaint.id))

        filters = []
        if not is_admin and employee_id:
            filters.append(
                (Complaint.raised_by == employee_id) | (Complaint.visibility == "PUBLIC")
            )
        if status:
            filters.append(Complaint.status == status)

        if filters:
            query = query.where(and_(*filters))
            count_query = count_query.where(and_(*filters))

        total = (await self.db.execute(count_query)).scalar() or 0
        result = await self.db.execute(
            query.order_by(Complaint.created_at.desc()).offset(skip).limit(limit)
        )
        complaints = result.scalars().all()
        return {"complaints": complaints, "total": total}

    async def update_status(
        self, complaint_id: uuid.UUID, data: ComplaintStatusUpdate, user_id: uuid.UUID
    ) -> None:
        complaint = await self.get_complaint(complaint_id)

        complaint.status = data.status
        if data.status in [ComplaintStatus.RESOLVED.value, ComplaintStatus.CLOSED.value]:
            complaint.resolved_at = datetime.now(timezone.utc)
            complaint.resolution_note = data.resolution_note

        await self.db.flush()

    async def add_comment(
        self,
        complaint_id: uuid.UUID,
        user_id: uuid.UUID,
        data: CommentCreate,
        actor_employee_id: uuid.UUID | None = None,
        is_manager: bool = False,
    ) -> ComplaintComment:
        complaint = await self.get_complaint(complaint_id)

        if not is_manager:
            is_owner = actor_employee_id is not None and str(complaint.raised_by) == str(actor_employee_id)
            is_public = complaint.visibility == ComplaintVisibility.PUBLIC.value
            if not (is_owner or is_public):
                raise ForbiddenError("You cannot comment on another employee's private complaint")

        effective_internal = bool(data.is_internal) if is_manager else False

        comment = ComplaintComment(
            complaint_id=complaint_id,
            author_id=user_id,
            content=data.content,
            is_internal=effective_internal,
        )
        self.db.add(comment)
        await self.db.flush()
        return comment
