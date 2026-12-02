import { ChangeDetectionStrategy, Component, computed, inject, OnInit, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { ApiCallsService } from '../../../../services/apicalls.service';
import { LockerUnitRow } from '../../../../models/site';
import { Toast } from '../../../../components/toast/toast';
import { FunctionsService } from '../../../../services/functions.service';

const SCHEMA = 'lockers';

@Component({
  selector: 'app-add-locker-unit',
  imports: [ReactiveFormsModule, RouterLink, Toast],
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

  saving  = signal(false);
  error   = signal<string | null>(null);
  success = signal<string | null>(null);

  form = this.fb.group({
    name:        ['', [Validators.required, Validators.maxLength(120)]],
    description: [''],
    isActive:    [true, Validators.required],
    address:     ['', Validators.required],
    state:       ['', Validators.required],
    zip:         ['', Validators.required],
    geoLocation: ['', Validators.required],
  });

  get f() {
    return this.form.controls;
  }

  ngOnInit() {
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

  onDiscard() {
    this.error.set(null);
    this.success.set(null);
    this.loadedValue ? this.form.reset(this.loadedValue) : this.form.reset();
  }

  private async loadUnit(id: string) {
    this.fs.show();
    this.loadingUnit.set(true);
    this.form.disable();
    try {
      const [u] = (await firstValueFrom(
        this.api.apiCall(`rest/v1/locker_units?id=eq.${id}&select=*`, 'GET', null, true, { schema: SCHEMA }),
      )) as LockerUnitRow[];
      if (!u) throw new Error('Locker unit not found.');
      this.form.patchValue({
        name:        u.name,
        description: u.description ?? '',
        isActive:    u.is_active,
        address:     u.address ?? '',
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
      const unit = await this.saveUnit();
      if (this.isEdit()) {
        this.success.set(`"${unit.name}" updated.`);
        this.loadedValue = this.form.getRawValue();
      } else {
        this.success.set(`"${unit.name}" saved.`);
        this.form.reset();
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

  private describeError(err: unknown): string {
    const e = err as { error?: { code?: string; message?: string }; message?: string; status?: number };
    if (e?.status === 401 || e?.status === 403) return 'You are not authorized to manage locker units. Please sign in again.';
    if (e?.error?.code === '23505') return 'A locker unit with that name already exists.';
    return e?.error?.message ?? e?.message ?? 'Something went wrong while saving the locker unit.';
  }
}
