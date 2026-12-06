import { ChangeDetectionStrategy, Component, computed, inject, OnInit, signal } from '@angular/core';
import { AbstractControl, FormArray, NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { ApiCallsService } from '../../../../services/apicalls.service';
import { LucidePlus, LucideTrash2 } from '@lucide/angular';
import { CompartmentRow, LockerCompartmentRow, LockerCompartmentStatus, LockerUnitRow, Option } from '../../../../models/site';
import { Toast } from '../../../../components/toast/toast';
import { FunctionsService } from '../../../../services/functions.service';

const SCHEMA = 'lockers';
const COMPARTMENT_COLUMNS = 'id,notes,is_active,status,locker_size_id,locker_unit_id,bay';

export const COMPARTMENT_STATUSES: Option<LockerCompartmentStatus>[] = [
  { value: 'available', label: 'Available' },
  { value: 'occupied', label: 'Occupied' },
  { value: 'maintenance', label: 'Maintenance' },
];

/** One editable row of the compartments list; `id` is null until the row is saved. */
function compartmentGroup(fb: NonNullableFormBuilder, row?: LockerCompartmentRow) {
  return fb.group({
    id:       fb.control<string | null>(row?.id ?? null),
    sizeId:   [row?.locker_size_id ?? '', Validators.required],
    bay:      fb.control<number | null>(row?.bay ?? null, [Validators.required, Validators.min(0)]),
    status:   fb.control<LockerCompartmentStatus>(row?.status ?? 'available', Validators.required),
    notes:    [row?.notes ?? ''],
    isActive: [row?.is_active ?? true],
  });
}
type CompartmentGroup = ReturnType<typeof compartmentGroup>;

/** Bay numbers used by more than one compartment row. */
function duplicateBays(compartments: FormArray<CompartmentGroup>): Set<number> {
  const seen = new Set<number>();
  const dupes = new Set<number>();
  for (const { bay } of compartments.getRawValue()) {
    if (bay === null) continue;
    seen.has(bay) ? dupes.add(bay) : seen.add(bay);
  }
  return dupes;
}

/** Array validator: every compartment in a unit needs its own bay number. */
function uniqueBays(compartments: AbstractControl) {
  return duplicateBays(compartments as FormArray<CompartmentGroup>).size ? { duplicateBay: true } : null;
}

@Component({
  selector: 'app-add-locker-unit',
  imports: [ReactiveFormsModule, RouterLink, Toast, LucidePlus, LucideTrash2],
  templateUrl: './add.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
})
export class AddLockerUnit implements OnInit {
  private fb    = inject(NonNullableFormBuilder);
  private api   = inject(ApiCallsService);
  private route = inject(ActivatedRoute);
  private fs    = inject(FunctionsService);

  /** Set when editing an existing unit (route `hardware/units/edit/:id`). */
  unitId = signal<string | null>(null);
  isEdit = computed(() => this.unitId() !== null);
  loadingUnit = signal(false);
  /** Snapshot of the loaded unit's form values so Discard can revert to them. */
  private loadedValue: ReturnType<AddLockerUnit['form']['getRawValue']> | null = null;
  /** Compartments as last read from the database, to revert on Discard and to work out deletions on save. */
  private loadedCompartments: LockerCompartmentRow[] = [];

  readonly statuses = COMPARTMENT_STATUSES;
  sizes = signal<Pick<CompartmentRow, 'id' | 'label'>[]>([]);

  saving  = signal(false);
  error   = signal<string | null>(null);
  success = signal<string | null>(null);

  form = this.fb.group({
    name:        ['', [Validators.required, Validators.maxLength(120)]],
    description: [''],
    isActive:    [true, Validators.required],
    address:     ['', Validators.required],
    city:        ['', Validators.required],
    state:       ['', Validators.required],
    zip:         ['', Validators.required],
    geoLocation: ['', Validators.required],
    compartments: this.fb.array<CompartmentGroup>([], uniqueBays),
  });

  get f() {
    return this.form.controls;
  }

  get compartments() {
    return this.form.controls.compartments;
  }

  ngOnInit() {
    this.loadSizes();
    const id = this.route.snapshot.paramMap.get('id');
    if (id) {
      this.unitId.set(id);
      this.loadUnit(id);
    }
  }

  invalid(name: keyof typeof this.form.controls) {
    const c = this.form.controls[name];
    return c.invalid && (c.touched || c.dirty);
  }

  setActive(isActive: boolean) {
    this.f.isActive.setValue(isActive);
    this.f.isActive.markAsDirty();
  }

  rowInvalid(c: CompartmentGroup, name: keyof CompartmentGroup['controls']) {
    const ctrl = c.controls[name];
    return ctrl.invalid && (ctrl.touched || ctrl.dirty);
  }

  /** True when another row already uses this row's bay number. */
  duplicateBay(c: CompartmentGroup) {
    const bay = c.controls.bay.value;
    return bay !== null && this.compartments.hasError('duplicateBay') && duplicateBays(this.compartments).has(bay);
  }

  addCompartment() {
    this.compartments.push(compartmentGroup(this.fb));
  }

  /** Drops the row from the form; a saved compartment is only deleted once the unit is saved. */
  removeCompartment(index: number) {
    this.compartments.removeAt(index);
    this.compartments.markAsDirty();
  }

  setCompartmentActive(c: CompartmentGroup, isActive: boolean) {
    c.controls.isActive.setValue(isActive);
    c.controls.isActive.markAsDirty();
  }

  private setCompartments(rows: LockerCompartmentRow[]) {
    this.loadedCompartments = rows;
    this.compartments.clear();
    for (const row of rows) this.compartments.push(compartmentGroup(this.fb, row));
  }

  private async loadSizes() {
    try {
      this.sizes.set(
        await firstValueFrom(
          this.api.apiCall('rest/v1/compartment_sizes?select=id,label&order=label.asc', 'GET', null, true, { schema: SCHEMA }),
        ),
      );
    } catch (err) {
      this.error.set(this.describeError(err));
    }
  }

  private fetchCompartments(unitId: string): Promise<LockerCompartmentRow[]> {
    return firstValueFrom(
      this.api.apiCall(
        `rest/v1/locker_compartments?locker_unit_id=eq.${unitId}&select=${COMPARTMENT_COLUMNS}&order=bay.asc`,
        'GET', null, true, { schema: SCHEMA },
      ),
    );
  }

  onDiscard() {
    this.error.set(null);
    this.success.set(null);
    this.loadedValue ? this.form.reset(this.loadedValue) : this.form.reset();
    this.setCompartments(this.loadedCompartments);
  }

  private async loadUnit(id: string) {
    this.fs.show();
    this.loadingUnit.set(true);
    this.form.disable();
    try {
      const [[u], compartments] = await Promise.all([
        firstValueFrom(
          this.api.apiCall(`rest/v1/locker_units?id=eq.${id}&select=*`, 'GET', null, true, { schema: SCHEMA }),
        ) as Promise<LockerUnitRow[]>,
        this.fetchCompartments(id),
      ]);
      if (!u) throw new Error('Locker unit not found.');
      this.setCompartments(compartments);
      this.form.patchValue({
        name:        u.name,
        description: u.description ?? '',
        isActive:    u.is_active,
        address:     u.address ?? '',
        city:        u.city ?? '',
        state:       u.state ?? '',
        zip:         u.zip ?? '',
        geoLocation: u.geo_location ?? '',
      });
      this.loadedValue = this.form.getRawValue();
    } catch (err) {
      this.error.set(this.describeError(err));
    } finally {
      this.fs.hide();
      this.loadingUnit.set(false);
      this.form.enable();
    }
  }

  async onSubmit() {
    this.error.set(null);
    this.success.set(null);
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    this.fs.show();
    this.saving.set(true);
    this.form.disable();

    try {
      const wasEdit = this.isEdit();
      const unit = await this.saveUnit();
      try {
        await this.saveCompartments(unit.id);
      } catch (err) {
        // The unit itself is saved: keep editing it so a retry doesn't create a duplicate
        this.unitId.set(unit.id);
        this.loadedValue = this.form.getRawValue();
        throw new Error(`"${unit.name}" was saved, but its compartments were not: ${this.describeError(err)}`);
      }
      if (wasEdit) {
        this.setCompartments(await this.fetchCompartments(unit.id));
        this.success.set(`"${unit.name}" updated.`);
        this.loadedValue = this.form.getRawValue();
      } else {
        this.success.set(`"${unit.name}" saved.`);
        this.form.reset();
        this.setCompartments([]);
      }
    } catch (err) {
      this.error.set(this.describeError(err));
    } finally {
      this.fs.hide();
      this.saving.set(false);
      this.form.enable();
    }
  }

  /** POST a new unit, or PATCH the one being edited. */
  private async saveUnit(): Promise<LockerUnitRow> {
    const v = this.form.getRawValue();
    const row = {
      name:         v.name.trim(),
      description:  v.description.trim() || null,
      is_active:    v.isActive,
      address:      v.address.trim(),
      city:         v.city.trim(),
      state:        v.state.trim(),
      zip:          v.zip.trim(),
      geo_location: v.geoLocation.trim(),
    };
    const id = this.unitId();
    const [unit] = await firstValueFrom(
      this.api.apiCall(id ? `rest/v1/locker_units?id=eq.${id}` : 'rest/v1/locker_units', id ? 'PATCH' : 'POST', row, true, {
        schema: SCHEMA,
        headers: { Prefer: 'return=representation' },
      }),
    );
    if (!unit) throw new Error('Locker unit not found.');
    return unit as LockerUnitRow;
  }

  /** Syncs the compartment rows to the unit: deletes removed ones, PATCHes edited ones, POSTs new ones. */
  private async saveCompartments(unitId: string) {
    const opts = { schema: SCHEMA };
    const toRow = (c: CompartmentGroup) => {
      const v = c.getRawValue();
      return {
        notes:          v.notes.trim() || null,
        is_active:      v.isActive,
        status:         v.status,
        locker_size_id: v.sizeId,
        locker_unit_id: unitId,
        bay:            v.bay,
      };
    };
    const groups  = this.compartments.controls;
    const keptIds = new Set(groups.map((c) => c.controls.id.value));
    const removed = this.loadedCompartments.filter((r) => !keptIds.has(r.id)).map((r) => r.id);
    const added   = groups.filter((c) => !c.controls.id.value).map(toRow);

    if (removed.length) {
      await firstValueFrom(
        this.api.apiCall(`rest/v1/locker_compartments?id=in.(${removed.join(',')})`, 'DELETE', null, true, opts),
      );
      this.loadedCompartments = this.loadedCompartments.filter((r) => !removed.includes(r.id));
    }
    await Promise.all(
      groups
        .filter((c) => c.controls.id.value && c.dirty)
        .map((c) =>
          firstValueFrom(
            this.api.apiCall(`rest/v1/locker_compartments?id=eq.${c.controls.id.value}`, 'PATCH', toRow(c), true, opts),
          ),
        ),
    );
    if (added.length) {
      const saved = (await firstValueFrom(
        this.api.apiCall('rest/v1/locker_compartments', 'POST', added, true, {
          ...opts,
          headers: { Prefer: 'return=representation' },
        }),
      )) as LockerCompartmentRow[];
      // Give the new rows their ids so a later retry doesn't insert them twice
      groups.filter((c) => !c.controls.id.value).forEach((c, i) => c.controls.id.setValue(saved[i]?.id ?? null));
      this.loadedCompartments = [...this.loadedCompartments, ...saved];
    }
  }

  private describeError(err: unknown): string {
    const e = err as { error?: { code?: string; message?: string }; message?: string; status?: number };
    if (e?.status === 401 || e?.status === 403) return 'You are not authorized to manage locker units. Please sign in again.';
    if (e?.error?.code === '23503') return 'A compartment that is in use cannot be deleted. Mark it inactive instead.';
    if (e?.error?.code === '23505' && e.error.message?.includes('locker_compartments')) return 'Another compartment in this unit already uses that bay.';
    if (e?.error?.code === '23505') return 'A locker unit with that name already exists.';
    return e?.error?.message ?? e?.message ?? 'Something went wrong while saving the locker unit.';
  }
}
